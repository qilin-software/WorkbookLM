package com.drillnotebook.app.service;

import com.drillnotebook.app.repository.BankRepository;
import com.drillnotebook.app.repository.KnowledgePointRepository;
import com.drillnotebook.app.repository.QuestionRepository;
import com.drillnotebook.app.service.KnowledgePointImportService.Section;
import com.drillnotebook.app.service.MarkdownQuestionParser.ParsedQuestion;
import jakarta.annotation.PreDestroy;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import org.springframework.dao.EmptyResultDataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

/** 后台只解析。确认时消费服务端快照，客户端不能替换题目或跨题库提交。 */
@Service
public class ImportPreviewService {
    public record Row(int index, String title, String detail, boolean duplicate, String source) {}
    public record State(String status, String message, int completed, int total, String strategy,
                        List<String> errors, List<String> warnings, List<Row> items) {}
    private record Preview(State state, List<ParsedQuestion> questions, List<Section> sections) {}
    private static final long IDLE_LIMIT = Duration.ofMinutes(30).toMillis();
    private static final int MAX_JOBS = 8;
    private final Map<String, Job> jobs = new HashMap<>();
    private final ThreadPoolExecutor pool = new ThreadPoolExecutor(2, 2, 0L, TimeUnit.MILLISECONDS,
            new ArrayBlockingQueue<>(MAX_JOBS), runnable -> {
                Thread thread = new Thread(runnable, "import-preview");
                thread.setDaemon(true);
                return thread;
            });
    private final BankRepository banks;
    private final QuestionRepository questions;
    private final KnowledgePointRepository points;
    private final SmartQuestionParser parser;
    private final QuestionImportService imports;
    private final KnowledgePointImportService knowledge;

    public ImportPreviewService(BankRepository banks, QuestionRepository questions, KnowledgePointRepository points,
            SmartQuestionParser parser, QuestionImportService imports, KnowledgePointImportService knowledge) {
        this.banks = banks;
        this.questions = questions;
        this.points = points;
        this.parser = parser;
        this.imports = imports;
        this.knowledge = knowledge;
    }

    private static final class Job {
        final long bank;
        long touched = System.currentTimeMillis();
        Future<?> task;
        volatile State state = new State("running", "正在解析文件", 0, 0, "", List.of(), List.of(), List.of());
        volatile Preview preview;
        Job(long bank) { this.bank = bank; }

        void progress(int done, int total) {
            if (Thread.currentThread().isInterrupted()) throw new CancellationException();
            state = new State("running", "正在处理导入内容", done, total, "", List.of(), List.of(), List.of());
        }
    }

    public String start(long bank, String format, String mode, String content, boolean allowAi) {
        requireBank(bank);
        if (format == null || !Set.of("json", "markdown", "pdf", "knowledge").contains(format))
            throw new IllegalArgumentException("不支持的导入格式");
        if (mode == null || !Set.of("auto", "rules", "ai").contains(mode)) throw new IllegalArgumentException("导入模式无效");
        if (!mode.equals("rules") && !allowAi) throw new IllegalArgumentException("请确认允许使用 AI，或切换到仅规则解析");
        if (content == null || content.isBlank()) throw new IllegalArgumentException("文件内容为空");
        String id = UUID.randomUUID().toString();
        Job job = new Job(bank);
        synchronized (jobs) {
            if (jobs.size() >= MAX_JOBS) throw new IllegalArgumentException("待处理的导入过多，请先关闭其他预览");
            job.task = pool.submit(() -> prepare(job, format, mode, content));
            jobs.put(id, job);
        }
        return id;
    }

    private void requireBank(long bank) {
        try { banks.find(bank); }
        catch (EmptyResultDataAccessException error) { throw new ResponseStatusException(HttpStatus.NOT_FOUND, "题库不存在"); }
    }

    private void prepare(Job job, String format, String mode, String content) {
        try {
            Preview preview = format.equals("knowledge")
                    ? previewKnowledge(job.bank, knowledge.preview(content, mode, job::progress))
                    : previewQuestions(job.bank, parser.parse(format, mode, content, null, job::progress));
            job.preview = preview;
            job.state = preview.state();
        } catch (CancellationException ignored) {
            // 取消或过期已从 jobs 移除；即使上游忽略中断，也不能再确认。
            job.state = errorState("导入已取消");
        } catch (Exception error) {
            job.state = errorState(error instanceof IllegalArgumentException && error.getMessage() != null
                    ? error.getMessage() : "生成预览失败，请检查文件后重试");
        }
    }

    private static State errorState(String reason) {
        return new State("error", reason, 0, 0, "", List.of(reason), List.of(), List.of());
    }

    private static State ready(String strategy, List<String> errors, List<String> warnings, List<Row> rows) {
        if (rows.isEmpty()) return errorState(errors.isEmpty() ? "未找到可导入的内容" : String.join("；", errors));
        return new State("ready", "请确认导入内容", 0, 0, strategy, errors, warnings, rows);
    }

    private Preview previewQuestions(long bank, SmartQuestionParser.Result result) throws Exception {
        Set<String> known = questions.contentHashes(bank);
        List<Row> rows = new ArrayList<>();
        List<ParsedQuestion> parsed = new ArrayList<>();
        for (var item : result.items()) {
            ParsedQuestion q = item.question();
            String hash = QuestionImportService.hash(q);
            boolean duplicate = known.contains(QuestionImportService.legacyHash(q)) || !known.add(hash);
            StringJoiner detail = new StringJoiner("\n");
            for (var opt : q.options()) detail.add(opt.get("key") + ". " + opt.get("text"));
            detail.add("答案：" + Objects.toString(q.answer(), "未提供"));
            if (q.analysis() != null && !q.analysis().isBlank()) detail.add("解析：" + q.analysis());
            if (q.chapter() != null && !q.chapter().isBlank()) detail.add("章节：" + q.chapter());
            rows.add(new Row(rows.size(), q.stem(), detail.toString(), duplicate, item.source()));
            parsed.add(q);
        }
        return new Preview(ready(result.strategy(), result.errors(), result.warnings(), rows), parsed, List.of());
    }

    private record PointKey(String title, String content, List<String> path) {
        PointKey(Section section) { this(section.title(), section.content(), section.headingPath()); }
    }

    private Set<PointKey> pointKeys(long bank) {
        Set<PointKey> keys = new HashSet<>();
        for (var point : points.findAll(bank)) keys.add(new PointKey(point.title, point.content, point.headingPath));
        return keys;
    }

    private Preview previewKnowledge(long bank, KnowledgePointImportService.Preview result) {
        var keys = pointKeys(bank);
        List<Row> rows = new ArrayList<>();
        for (Section section : result.sections()) {
            String path = String.join(" / ", section.headingPath());
            String detail = path.isEmpty() ? section.content() : path + "\n" + section.content();
            rows.add(new Row(rows.size(), section.title(), detail, !keys.add(new PointKey(section)),
                    result.strategy().equals("rules") ? "rules" : "ai"));
        }
        return new Preview(ready(result.strategy(), result.errors(), result.warnings(), rows), List.of(), result.sections());
    }

    private Job requireJob(long bank, String id) {
        Job job = jobs.get(id);
        if (job == null || job.bank != bank) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "预览不存在或已过期，请重新导入");
        job.touched = System.currentTimeMillis();
        return job;
    }

    public State get(long bank, String id) {
        synchronized (jobs) {
            State state = requireJob(bank, id).state;
            if (state.status().equals("error")) jobs.remove(id);
            return state;
        }
    }

    public void cancel(long bank, String id) {
        synchronized (jobs) {
            requireJob(bank, id).task.cancel(true);
            jobs.remove(id);
            pool.purge();
        }
    }

    @Scheduled(fixedDelay = 60_000)
    void expire() {
        long threshold = System.currentTimeMillis() - IDLE_LIMIT;
        synchronized (jobs) {
            jobs.values().removeIf(job -> {
                if (job.touched >= threshold) return false;
                job.task.cancel(true);
                return true;
            });
            pool.purge();
        }
    }

    @PreDestroy void shutdown() { pool.shutdownNow(); }

    public Map<String, Object> confirm(long bank, String id, List<Integer> indices) {
        requireBank(bank);
        Preview preview;
        synchronized (jobs) {
            Job job = requireJob(bank, id);
            preview = job.preview;
            if (preview == null || !preview.state().status().equals("ready")) throw new IllegalArgumentException("预览尚未就绪");
            if (indices == null || indices.isEmpty() || new HashSet<>(indices).size() != indices.size()
                    || indices.stream().anyMatch(i -> i == null || i < 0 || i >= preview.state().items().size()))
                throw new IllegalArgumentException("请选择有效的导入条目");
            jobs.remove(id);
        }
        State state = preview.state();
        var selected = indices.stream().sorted().toList();
        if (preview.sections().isEmpty()) {
            var parsed = selected.stream().map(preview.questions()::get).toList();
            return imports.importParsed(bank, parsed, state.strategy()).withDiagnostics(state.errors(), state.warnings()).toMap();
        }
        var known = pointKeys(bank);
        var sections = selected.stream().map(preview.sections()::get).filter(s -> known.add(new PointKey(s))).toList();
        var result = new LinkedHashMap<>(knowledge.save(bank, sections, state.strategy()));
        var errors = new ArrayList<>(state.errors());
        if (result.get("errors") instanceof List<?> failures) failures.forEach(e -> errors.add(e.toString()));
        result.put("errors", errors);
        result.put("failed", errors.size());
        result.put("skipped", selected.size() - sections.size());
        result.put("warnings", state.warnings());
        return result;
    }
}
