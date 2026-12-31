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
    public record Row(int index, String title, String detail, boolean duplicate, String source,
                      boolean missingAnswer, String suggestedAnswer, boolean reviewRequired) {
        Row(int index, String title, String detail, boolean duplicate, String source) {
            this(index, title, detail, duplicate, source, false, "", false);
        }
    }
    public record State(String status, String message, int completed, int total, String strategy,
                        List<String> errors, List<String> warnings, List<Row> items) {}
    private record Preview(State state, List<ParsedQuestion> questions, List<Section> sections, int skipped) {
        Preview(State state, List<ParsedQuestion> questions, List<Section> sections) { this(state, questions, sections, 0); }
    }
    private static final long IDLE_LIMIT = Duration.ofMinutes(30).toMillis();
    private static final int MAX_JOBS = 8;
    private final Map<String, Job> jobs = new HashMap<>();
    private final ThreadPoolExecutor pool = new ThreadPoolExecutor(2, 2, 0L, TimeUnit.MILLISECONDS,
            new ArrayBlockingQueue<>(MAX_JOBS), runnable -> {
                Thread thread = new Thread(runnable, "import-preview");
                thread.setDaemon(true);
                return thread;
            });
    private final AiService ai;
    private final BankRepository banks;
    private final QuestionRepository questions;
    private final KnowledgePointRepository points;
    private final SmartQuestionParser parser;
    private final QuestionImportService imports;
    private final KnowledgePointImportService knowledge;

    public ImportPreviewService(AiService ai, BankRepository banks, QuestionRepository questions, KnowledgePointRepository points,
            SmartQuestionParser parser, QuestionImportService imports, KnowledgePointImportService knowledge) {
        this.ai = ai;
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

    public String start(long bank, String format, String mode, String content, boolean allowAi, String missingAnswerPolicy) {
        requireBank(bank);
        if (format == null || !Set.of("json", "markdown", "pdf", "knowledge").contains(format))
            throw new IllegalArgumentException("不支持的导入格式");
        if (mode == null || !Set.of("auto", "rules", "ai").contains(mode)) throw new IllegalArgumentException("导入模式无效");
        if (!mode.equals("rules") && !allowAi) throw new IllegalArgumentException("请确认允许使用 AI，或切换到仅规则解析");
        if (content == null || content.isBlank()) throw new IllegalArgumentException("文件内容为空");
        String policy = Objects.requireNonNullElse(missingAnswerPolicy, "keep");
        if (!Set.of("keep", "skip", "generate").contains(policy) || (format.equals("knowledge") && !policy.equals("keep")))
            throw new IllegalArgumentException("缺失答案处理方式无效");
        if (policy.equals("generate") && (mode.equals("rules") || !allowAi))
            throw new IllegalArgumentException("生成参考答案需要选择智能或 AI 模式并授权");
        String id = UUID.randomUUID().toString();
        Job job = new Job(bank);
        synchronized (jobs) {
            if (jobs.size() >= MAX_JOBS) throw new IllegalArgumentException("待处理的导入过多，请先关闭其他预览");
            job.task = pool.submit(() -> prepare(job, format, mode, content, policy));
            jobs.put(id, job);
        }
        return id;
    }

    private void requireBank(long bank) {
        try { banks.find(bank); }
        catch (EmptyResultDataAccessException error) { throw new ResponseStatusException(HttpStatus.NOT_FOUND, "题库不存在"); }
    }

    private void prepare(Job job, String format, String mode, String content, String policy) {
        try {
            Preview preview = format.equals("knowledge")
                    ? previewKnowledge(job.bank, knowledge.preview(content, mode, job::progress))
                    : previewQuestions(job, parser.parse(format, mode, content, null, job::progress), policy);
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

    private Preview previewQuestions(Job job, SmartQuestionParser.Result result, String policy) throws Exception {
        Set<String> known = questions.contentHashes(job.bank);
        List<Row> rows = new ArrayList<>();
        List<ParsedQuestion> parsed = new ArrayList<>();
        List<String> warnings = new ArrayList<>(result.warnings());
        int skipped = 0;
        int total = (int) result.items().stream().filter(item -> item.question().answer().isBlank()).count();
        int done = 0;
        for (var item : result.items()) {
            QuestionFragment.checkCancelled();
            ParsedQuestion q = item.question();
            boolean missing = q.answer().isBlank();
            if (missing && policy.equals("skip")) {
                skipped++;
                continue;
            }
            String hash = QuestionImportService.hash(q);
            boolean duplicate = known.contains(QuestionImportService.legacyHash(q)) || !known.add(hash);
            StringJoiner detail = new StringJoiner("\n");
            boolean hasTitle = q.title() != null && !q.title().isBlank();
            if (hasTitle) detail.add(q.stem());
            for (var opt : q.options()) detail.add(opt.get("key") + ". " + opt.get("text"));
            if (!missing) detail.add("答案：" + q.answer());
            if (q.analysis() != null && !q.analysis().isBlank()) detail.add("解析：" + q.analysis());
            if (q.chapter() != null && !q.chapter().isBlank()) detail.add("章节：" + q.chapter());
            String suggestion = "";
            if (missing && policy.equals("generate")) {
                job.state = new State("running", "正在生成参考答案", done, total, "", List.of(), List.of(), List.of());
                if (!duplicate && !item.reviewRequired()) {
                    try {
                        String value = QuestionTypeRules.canonicalAnswer(q.type(), ai.suggestImportAnswer(q));
                        QuestionTypeRules.validate(q.type(), value, q.options());
                        suggestion = value;
                    } catch (CancellationException error) {
                        throw error;
                    } catch (IllegalArgumentException | ChatTurnRejectException error) {
                        // 无法生成或格式无效时，保留原题，绝不将无效答案写入快照。
                    }
                    QuestionFragment.checkCancelled();
                    if (suggestion.isBlank()) warnings.add("预览第 " + (rows.size() + 1) + " 题未获得有效参考答案，已留空");
                }
                done++;
            }
            rows.add(new Row(rows.size(), hasTitle ? q.title() : q.stem(), detail.toString(), duplicate,
                    item.source(), missing, suggestion, item.reviewRequired()));
            parsed.add(q);
        }
        if (skipped > 0) warnings.add("已按设置跳过 " + skipped + " 道缺少答案的题目");
        State state = rows.isEmpty() && skipped > 0
                ? new State("ready", "没有可导入的题目，可返回改选保留空答案", 0, 0, result.strategy(), result.errors(), warnings, rows)
                : ready(result.strategy(), result.errors(), warnings, rows);
        return new Preview(state, parsed, List.of(), skipped);
    }

    private static ParsedQuestion withAnswer(ParsedQuestion q, String answer) {
        return new ParsedQuestion(q.type(), q.title(), q.stem(), q.options(), answer, q.analysis(), q.difficulty(),
                q.tags(), q.chapter(), q.groupId(), q.orderInGroup());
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

    public Map<String, Object> confirm(long bank, String id, List<Integer> indices, List<Integer> acceptedAnswers) {
        Set<Integer> accepted = acceptedAnswers == null ? Set.of() : new HashSet<>(acceptedAnswers);
        requireBank(bank);
        Preview preview;
        synchronized (jobs) {
            Job job = requireJob(bank, id);
            preview = job.preview;
            if (preview == null || !preview.state().status().equals("ready")) throw new IllegalArgumentException("预览尚未就绪");
            if (indices == null || indices.isEmpty() || new HashSet<>(indices).size() != indices.size()
                    || indices.stream().anyMatch(i -> i == null || i < 0 || i >= preview.state().items().size()))
                throw new IllegalArgumentException("请选择有效的导入条目");
            if (!new HashSet<>(indices).containsAll(accepted) || accepted.stream().anyMatch(i ->
                    preview.state().items().get(i).suggestedAnswer().isBlank()))
                throw new IllegalArgumentException("仅能采纳已选题目的有效参考答案");
            jobs.remove(id);
        }
        State state = preview.state();
        var selected = indices.stream().sorted().toList();
        if (preview.sections().isEmpty()) {
            var parsed = selected.stream().map(i -> {
                ParsedQuestion q = preview.questions().get(i);
                return accepted.contains(i) ? withAnswer(q, state.items().get(i).suggestedAnswer()) : q;
            }).toList();
            var saved = imports.importParsed(bank, parsed, state.strategy()).withDiagnostics(state.errors(), state.warnings());
            var response = saved.toMap();
            response.put("skipped", saved.skipped() + preview.skipped());
            return response;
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
