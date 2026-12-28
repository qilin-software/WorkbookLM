package com.drillnotebook.app.service;

import static com.drillnotebook.app.service.QuestionFragment.checkCancelled;

import com.drillnotebook.app.service.MarkdownQuestionParser.ParsedQuestion;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.BiConsumer;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;

@Service
public class SmartQuestionParser {
    public record Item(ParsedQuestion question, String source, boolean reviewRequired) {
        public Item(ParsedQuestion question, String source) { this(question, source, false); }
    }
    public record Result(List<Item> items, List<String> errors, List<String> warnings, String strategy) {}

    private static final Pattern FRONTMATTER = Pattern.compile("(?m)^---\\h*\\R(?:\\h*\\R)*\\h*[\\w-]+\\h*:");
    private static final Pattern EXPORT = Pattern.compile("(?m)^>\\h*题型[：:]|^\\*\\*(?:参考)?答案[：:]\\*\\*");
    private final MarkdownQuestionParser markdown;
    private final ExportMarkdownParser exported;
    private final JsonQuestionParser json;
    private final PdfTextExtractor extractor;
    private final PdfTextAdapter adapter;
    private final AiService ai;

    public SmartQuestionParser(MarkdownQuestionParser markdown, ExportMarkdownParser exported,
                               JsonQuestionParser json, PdfTextExtractor extractor, PdfTextAdapter adapter,
                               AiService ai) {
        this.markdown = markdown;
        this.exported = exported;
        this.json = json;
        this.extractor = extractor;
        this.adapter = adapter;
        this.ai = ai;
    }

    /** progress 为已完成 AI 批次/总批次；重试不重复计数。纯规则路径为 1/1。 */
    public Result parse(String format, String mode, String content, String masterPassword,
                        BiConsumer<Integer, Integer> progress) {
        checkCancelled();
        if (format == null || !List.of("markdown", "json", "pdf").contains(format)) throw new IllegalArgumentException("不支持的题库格式");
        if (mode == null || !List.of("rules", "auto", "ai").contains(mode)) throw new IllegalArgumentException("不支持的解析模式");
        if (content == null || content.isBlank()) throw new IllegalArgumentException("题库内容为空");
        String text = "pdf".equals(format) ? extractPdf(content) : content;
        if (text.startsWith("﻿")) text = text.substring(1);
        checkCancelled();
        List<String> warnings = new ArrayList<>();
        List<String> errors = new ArrayList<>();
        boolean forceAi = "ai".equals(mode);
        boolean export = "markdown".equals(format) && !FRONTMATTER.matcher(text).find() && EXPORT.matcher(text).find();
        List<QuestionFragment> parts = forceAi ? List.of() : rules(format, text, export, warnings);
        if (parts.isEmpty()) parts = List.of(QuestionFragment.failed(1, text, "未识别出题目结构"));

        // 先登记所有规则题，包括出现在坏题之后的题，避免合并顺序影响优先级。
        Map<String, ParsedQuestion> known = new HashMap<>();
        List<QuestionFragment> pending = new ArrayList<>();
        for (QuestionFragment part : parts) {
            checkCancelled();
            if (part.question() != null) {
                known.putIfAbsent(key(part.question()), part.question());
            } else if ("rules".equals(mode) || part.raw().isBlank()) {
                errors.add(part.error());
            } else {
                if (part.error().contains("截断")) warnings.add(part.error());
                pending.add(part);
            }
        }
        Map<QuestionFragment, List<ParsedQuestion>> repairs;
        if (pending.isEmpty()) {
            if (progress != null) progress.accept(1, 1);
            repairs = Map.of();
        } else {
            repairs = new QuestionAiRepair(ai, json, format, masterPassword, errors, warnings)
                    .run(pending, progress, forceAi);
        }
        List<Item> items = new ArrayList<>();
        boolean hasRules = !known.isEmpty();
        boolean hasAi = false;
        for (QuestionFragment part : parts) {
            checkCancelled();
            if (part.question() != null) {
                items.add(new Item(part.question(), "rules", part.reviewRequired()));
                continue;
            }
            for (ParsedQuestion question : repairs.getOrDefault(part, List.of())) {
                ParsedQuestion prior = known.putIfAbsent(key(question), question);
                if (prior != null) {
                    String reason = prior.type().equals(question.type()) && prior.answer().equals(question.answer())
                            && prior.options().equals(question.options()) ? "重复" : "冲突";
                    warnings.add("第 " + part.number() + " 题：AI 题干与已有题目" + reason + "，保留原题，忽略 AI 结果");
                    continue;
                }
                items.add(new Item(question, "ai"));
                hasAi = true;
            }
        }
        String strategy = export ? "export-rules" : "rules";
        if (hasAi) strategy = hasRules ? "hybrid" : "ai-fallback";
        else if (!hasRules && !pending.isEmpty()) strategy = "ai-fallback";
        return new Result(List.copyOf(items), List.copyOf(errors), List.copyOf(warnings), strategy);
    }

    private static String key(ParsedQuestion question) {
        return question.stem().strip().replaceAll("(?U)\\s+", " ").toLowerCase(Locale.ROOT);
    }

    private String extractPdf(String content) {
        byte[] bytes;
        try {
            bytes = Base64.getDecoder().decode(content.replaceAll("\\s+", ""));
        } catch (IllegalArgumentException ex) {
            throw new IllegalArgumentException("PDF Base64 编码无效", ex);
        }
        String text = extractor.extract(bytes);
        if (text == null || text.codePoints().noneMatch(Character::isLetter)
                || text.chars().filter(c -> c == 0xfffd).count() * 4 > text.length()) {
            throw new IllegalArgumentException("PDF 未提取到有效文字，可能为扫描件，请先进行 OCR 识别");
        }
        return text;
    }

    private List<QuestionFragment> rules(String format, String text, boolean export, List<String> warnings) {
        if ("json".equals(format)) {
            try {
                return json.fragments(text);
            } catch (IllegalArgumentException ex) {
                return List.of(QuestionFragment.failed(1, text, ex.getMessage()));
            }
        }
        if (export) return exported.fragments(text);
        if ("markdown".equals(format) && (text.stripLeading().startsWith("---") || FRONTMATTER.matcher(text).find()
                || text.contains("\n==="))) return markdown.fragments(text);

        List<QuestionFragment> result = new ArrayList<>();
        for (var block : adapter.blocks(text)) {
            var fragment = QuestionFragment.parse(block.number(), block.raw(), () -> markdown.parse(block.markdown()).get(0));
            result.add(block.reviewRequired() && fragment.question() != null
                    ? new QuestionFragment(block.number(), block.raw(), fragment.question(), null, true) : fragment);
        }
        if (result.isEmpty() || result.stream().anyMatch(part -> part.question() == null)) {
            warnings.add("部分题目结构不完整，规则解析置信度低，请核对原文");
        }
        return result;
    }
}
