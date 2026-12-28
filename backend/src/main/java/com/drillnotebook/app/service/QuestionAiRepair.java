package com.drillnotebook.app.service;

import static com.drillnotebook.app.service.QuestionFragment.checkCancelled;

import com.drillnotebook.app.service.MarkdownQuestionParser.ParsedQuestion;
import java.util.ArrayList;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CancellationException;
import java.util.function.BiConsumer;
import java.util.regex.Pattern;

/** 每次导入单独持有诊断信息。不同失败片段不拼接，避免 AI 漏题时错配原题号。 */
final class QuestionAiRepair {
    private static final String TRUNCATED = "__TRUNCATED_BY_MAX_TOKENS__";
    private static final Pattern QUESTION_START = Pattern.compile(
            "(?m)^(?=\\h*(?:#{3}\\h+|(?:第\\h*)?\\d{1,9}[.、．)）题]|---\\h*\\R\\h*type\\h*:))|(?<=\\}),\\s*(?=\\{)");
    private record Batch(QuestionFragment part, String text) {}
    private boolean rateLimited;
    private final AiService ai;
    private final JsonQuestionParser json;
    private final String format;
    private final String password;
    private final List<String> errors;
    private final List<String> warnings;

    QuestionAiRepair(AiService ai, JsonQuestionParser json, String format, String password,
                     List<String> errors, List<String> warnings) {
        this.ai = ai;
        this.json = json;
        this.format = format;
        this.password = password;
        this.errors = errors;
        this.warnings = warnings;
    }

    Map<QuestionFragment, List<ParsedQuestion>> run(List<QuestionFragment> parts,
                                                    BiConsumer<Integer, Integer> progress, boolean forceAi) {
        Map<QuestionFragment, List<ParsedQuestion>> result = new IdentityHashMap<>();
        int limit;
        try {
            limit = ai.importChunkChars();
        } catch (RuntimeException ex) {
            propagateCancellation(ex);
            for (var part : parts) errors.add(label(part, forceAi) + "AI 导入配置不可用");
            return result;
        }
        List<Batch> batches = new ArrayList<>();
        for (var part : parts) split(part, limit > 0 ? limit : 6000, batches);
        if (progress != null) progress.accept(0, batches.size());
        int done = 0;
        for (Batch batch : batches) {
            checkCancelled();
            String label = label(batch.part(), forceAi) + "AI 第 " + (done + 1) + " 批";
            List<ParsedQuestion> questions = parseBatch(batch.text(), label);
            result.computeIfAbsent(batch.part(), ignored -> new ArrayList<>()).addAll(questions);
            if (rateLimited) {
                int remaining = batches.size() - done - 1;
                errors.add(label + "遇到服务限流（HTTP 429），已停止本次 AI 解析。"
                        + (remaining > 0 ? "另有 " + remaining + " 批未处理。" : "") + "已保留解析成功的题目，请稍后重试。");
                break;
            }
            done++;
            if (progress != null) progress.accept(done, batches.size());
            checkCancelled();
        }
        return result;
    }

    private static String label(QuestionFragment part, boolean forceAi) {
        return forceAi ? "" : part.error() + "；";
    }

    private List<ParsedQuestion> parseBatch(String text, String label) {
        List<ParsedQuestion> recovered = new ArrayList<>();
        for (int attempt = 0; attempt < 2; attempt++) {
            checkCancelled();
            try {
                String reply = ai.parseQuestionsFromText(text, password, format);
                checkCancelled();
                if (reply == null || reply.isBlank()) throw new IllegalArgumentException("AI 未返回题目");
                boolean truncated = reply.contains(TRUNCATED);
                if (truncated) {
                    warnings.add(label + "输出被截断，请核对是否缺题");
                    reply = reply.replace("/*" + TRUNCATED + "*/", "").replace(TRUNCATED, "");
                }
                List<QuestionFragment> parsed = json.fragments(reply);
                List<ParsedQuestion> valid = new ArrayList<>();
                List<String> invalid = new ArrayList<>();
                for (var entry : parsed) {
                    if (entry.question() == null) invalid.add(entry.error());
                    else valid.add(entry.question());
                }
                // 重试可能只返回第一次缺失的尾题；已校验的完整题交给统一合并逻辑去重。
                for (var question : valid) {
                    if (attempt == 0 || !recovered.contains(question)) recovered.add(question);
                }
                if (!truncated && invalid.isEmpty()) return recovered;
                if (invalid.stream().anyMatch(e -> e.contains("截断"))) warnings.add(label + " JSON 被截断");
                if (attempt == 1) {
                    for (String error : invalid) errors.add(label + "返回的" + error);
                    if (truncated && invalid.isEmpty()) errors.add(label + "重试后仍被截断");
                }
            } catch (RuntimeException ex) {
                propagateCancellation(ex);
                if (String.valueOf(ex.getMessage()).matches("(?is).*(?:HTTP\\s*429\\b|Too many requests|Throttling\\.ServiceOverloaded).*")) {
                    rateLimited = true;
                    return recovered;
                }
                if (attempt == 1) errors.add(label + "重试后仍解析失败："
                        + (ex instanceof IllegalArgumentException ? ex.getMessage() : "AI 服务暂时不可用"));
            }
            if (attempt == 0) warnings.add(label + "未完整解析，仅重试此批次");
        }
        return recovered;
    }

    private static void propagateCancellation(RuntimeException ex) {
        if (ex instanceof CancellationException cancelled) throw cancelled;
        for (Throwable cause = ex.getCause(); cause != null; cause = cause.getCause()) {
            if (cause instanceof InterruptedException) Thread.currentThread().interrupt();
            if (cause instanceof CancellationException cancelled) throw cancelled;
        }
        checkCancelled();
    }

    private static void split(QuestionFragment part, int limit, List<Batch> batches) {
        String text = part.raw();
        var starts = QUESTION_START.matcher(text);
        boolean next = starts.find();
        for (int start = 0; start < text.length();) {
            checkCancelled();
            int end = start + Math.min(limit, text.length() - start);
            if (end < text.length()) {
                int boundary = start;
                while (next && starts.end() <= end) {
                    boundary = starts.end();
                    next = starts.find();
                }
                if (boundary > start) end = boundary;
                else {
                    String window = text.substring(start, end);
                    int newline = window.lastIndexOf("\n\n");
                    if (newline < 0) newline = window.lastIndexOf('\n');
                    if (newline >= 0) end = start + newline + 1;
                }
                if (Character.isHighSurrogate(text.charAt(end - 1))) end += end == start + 1 ? 1 : -1;
            }
            String chunk = text.substring(start, end);
            if (!chunk.isBlank()) batches.add(new Batch(part, chunk));
            start = end;
        }
    }
}
