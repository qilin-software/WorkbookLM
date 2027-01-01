package com.drillnotebook.app.service;

import com.drillnotebook.app.repository.QuestionRepository;
import com.fasterxml.jackson.core.JsonProcessingException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Service;

@Service
public class QuestionImportService {

    private final QuestionRepository questions;
    private final SmartQuestionParser parser;

    public QuestionImportService(QuestionRepository questions, SmartQuestionParser parser) {
        this.questions = questions;
        this.parser = parser;
    }

    public ImportResult importMarkdown(long bankId, String source) {
        return importSource(bankId, "markdown", source, "auto", null);
    }

    public ImportResult importJson(long bankId, String source) {
        return importSource(bankId, "json", source, "auto", null);
    }

    ImportResult importSource(long bankId, String format, String source, String mode, String password) {
        var result = parser.parse(format, mode, source, password, (done, total) -> {});
        var parsed = result.items().stream().map(SmartQuestionParser.Item::question).toList();
        if (parsed.isEmpty()) throw new IllegalArgumentException(result.errors().isEmpty()
                ? "没有找到有效题目" : String.join("；", result.errors()));
        return importParsed(bankId, parsed, result.strategy()).withDiagnostics(result.errors(), result.warnings());
    }

    public ImportResult importParsed(long bankId, List<MarkdownQuestionParser.ParsedQuestion> parsed, String strategy) {
        List<String> errors = new ArrayList<>();
        int imported = 0;
        int skipped = 0;
        for (int index = 0; index < parsed.size(); index++) {
            MarkdownQuestionParser.ParsedQuestion item = parsed.get(index);
            try {
                String hash = hash(item);
                String legacyHash = legacyHash(item);
                if (questions.findByHash(bankId, hash) != null
                        || (!legacyHash.equals(hash) && questions.findByHash(bankId, legacyHash) != null)) {
                    skipped++;
                    continue;
                }
                questions.insert(bankId, item.type(), item.title(), item.stem(), questions.optionsJson(item.options()),
                        item.answer(), item.analysis(), item.difficulty(), questions.tagsJson(item.tags()),
                        item.chapter(), item.groupId(), item.orderInGroup(), hash);
                imported++;
            } catch (Exception error) {
                errors.add("第 " + (index + 1) + " 题：" + (error.getMessage() == null ? "导入失败" : error.getMessage()));
            }
        }
        questions.rebuildFts();
        return new ImportResult(imported, skipped, errors.size(), errors, strategy, List.of());
    }

    public static String hash(MarkdownQuestionParser.ParsedQuestion item) throws NoSuchAlgorithmException, JsonProcessingException {
        String prefix = QuestionTypeRules.isChoice(item.type()) ? "" : item.type();
        return digest(prefix + item.stem() + item.options() + item.answer());
    }

    static String legacyHash(MarkdownQuestionParser.ParsedQuestion item) throws NoSuchAlgorithmException {
        return digest(item.stem() + item.options() + item.answer());
    }

    private static String digest(String material) throws NoSuchAlgorithmException {
        byte[] value = MessageDigest.getInstance("SHA-256").digest(material.getBytes(StandardCharsets.UTF_8));
        return HexFormat.of().formatHex(value);
    }

    public record ImportResult(int imported, int skipped, int failed, List<String> errors, String strategy, List<String> warnings) {
        public ImportResult withDiagnostics(List<String> parseErrors, List<String> warnings) {
            List<String> all = new ArrayList<>(parseErrors);
            all.addAll(errors);
            return new ImportResult(imported, skipped, failed + parseErrors.size(), all, strategy, warnings);
        }

        public Map<String, Object> toMap() {
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("imported", imported);
            result.put("skipped", skipped);
            result.put("failed", failed);
            result.put("errors", errors);
            result.put("strategy", strategy);
            result.put("warnings", warnings);
            return result;
        }
    }
}
