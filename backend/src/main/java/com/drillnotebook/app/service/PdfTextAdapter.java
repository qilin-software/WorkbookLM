package com.drillnotebook.app.service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.stereotype.Component;

/**
 * 将 PDF 提取的原始文本转换为规整 Markdown。
 * 处理 Z 场景混合版式：版式 Y（题答案一体）、版式 X（题答案分离）、混合。
 */
@Component
public class PdfTextAdapter {
    private static final Pattern QUESTION_NUMBER = Pattern.compile("^\\s*(?:第\\s*)?(\\d{1,9})\\s*(?:[.、．)）]|题[：:]?)\\s*");
    private static final Pattern OPTION = Pattern.compile("^\\s*([A-Za-z])[.．、\\)）]\\s*(.*)$");
    private static final Pattern ANSWER_MARKER =
            Pattern.compile("^(?:(?:正确答案|参考答案|答案|答)[：:]|【(?:正确答案|答案)】[：:]?)\\s*(.*)$");
    private static final Pattern ANALYSIS_PREFIX =
            Pattern.compile("^\\s*(?:解析|【解析】|【分析】)[：:]?\\s*(.*)$");
    private static final Pattern REFERENCE_SECTION =
            Pattern.compile("^\\s*【?(?:参考答案(?:及解析)?|答案及解析|答案与解析)】?[：:]?\\s*$");

    public record AdapterResult(
            String markdown,
            int totalQuestions,
            int completeFrontmatter,
            int validOptions,
            double confidence
    ) {}

    record Block(int number, String raw, String markdown, boolean answered, boolean choices) {}

    List<Block> blocks(String rawText) {
        if (rawText == null || rawText.isBlank()) return List.of();
        String text = rawText.replace("\r\n", "\n").replace('\r', '\n');
        Map<Integer, String> references = scanReferenceAnswers(text);
        List<Block> result = new ArrayList<>();
        for (ParsedBlock block : splitIntoBlocks(text)) {
            QuestionFragment.checkCancelled();
            String answer = block.inlineAnswer != null ? block.inlineAnswer : references.get(block.number);
            String raw = block.raw.toString().strip();
            if (block.inlineAnswer == null && answer != null) raw += "\n参考答案：" + answer;
            if (!block.options.isEmpty() && answer != null) {
                String[] pieces = answer.split("\\s{2,}", 2);
                answer = cleanAnswer(pieces[0]);
                if (pieces.length == 2) block.analysisLines.add(0, pieces[1]);
            }
            String type = inferType(block.options, answer);
            result.add(new Block(block.number, raw, formatQuestion(block, type, answer),
                    answer != null && !answer.isBlank(), block.options.size() >= 2));
        }
        return result;
    }

    public AdapterResult adapt(String rawText) {
        List<Block> blocks = blocks(rawText);
        List<String> markdownParts = new ArrayList<>();
        int completeFrontmatter = 0;
        int validOptions = 0;
        for (Block block : blocks) {
            if (block.answered()) completeFrontmatter++;
            if (block.choices()) validOptions++;
            markdownParts.add(block.markdown());
        }
        String markdown = String.join("\n", markdownParts);
        double confidence = computeConfidence(blocks.size(), completeFrontmatter, validOptions);
        return new AdapterResult(markdown, blocks.size(), completeFrontmatter, validOptions, confidence);
    }

    private List<ParsedBlock> splitIntoBlocks(String text) {
        List<ParsedBlock> blocks = new ArrayList<>();
        String[] lines = text.split("\n");
        ParsedBlock current = null;
        boolean inReferenceSection = false;
        for (String line : lines) {
            if (REFERENCE_SECTION.matcher(line).find()) {
                inReferenceSection = true;
                if (current != null) { blocks.add(current); current = null; }
                continue;
            }
            if (inReferenceSection) continue;
            Matcher numberMatcher = QUESTION_NUMBER.matcher(line);
            if (numberMatcher.find()) {
                if (current != null) blocks.add(current);
                int number = Integer.parseInt(numberMatcher.group(1));
                String stem = line.substring(numberMatcher.end()).trim();
                current = new ParsedBlock(number, stem);
                current.raw.append(line).append('\n');
            } else if (current != null) {
                current.raw.append(line).append('\n');
                String clean = line.strip();
                Matcher answer = ANSWER_MARKER.matcher(clean);
                Matcher analysis = ANALYSIS_PREFIX.matcher(clean);
                Matcher option = OPTION.matcher(clean);
                if (answer.matches()) {
                    current.inlineAnswer = answer.group(1).strip();
                } else if (analysis.matches()) {
                    current.inAnalysis = true;
                    current.analysisLines.add(analysis.group(1).strip());
                } else if (current.inAnalysis) {
                    current.analysisLines.add(clean);
                } else if (option.matches()) {
                    Map<String, String> item = new LinkedHashMap<>();
                    item.put("key", option.group(1).toUpperCase());
                    item.put("text", option.group(2).trim());
                    current.options.add(item);
                } else if (!clean.isEmpty()) {
                    if (current.options.isEmpty()) current.stem += "\n" + clean;
                    else {
                        var last = current.options.get(current.options.size() - 1);
                        last.put("text", last.get("text") + " " + clean);
                    }
                }
            }
        }
        if (current != null) blocks.add(current);
        return blocks;
    }

    private Map<Integer, String> scanReferenceAnswers(String text) {
        Map<Integer, String> answerMap = new LinkedHashMap<>();
        String[] lines = text.split("\n");
        boolean inReferenceSection = false;
        for (String line : lines) {
            if (REFERENCE_SECTION.matcher(line).find()) {
                inReferenceSection = true;
                continue;
            }
            if (inReferenceSection) {
                Matcher numberMatcher = QUESTION_NUMBER.matcher(line);
                if (numberMatcher.find()) {
                    int number = Integer.parseInt(numberMatcher.group(1));
                    String rest = line.substring(numberMatcher.end()).trim();
                    Matcher answerMatcher = ANSWER_MARKER.matcher(rest);
                    String answer = answerMatcher.matches() ? answerMatcher.group(1) : rest;
                    if (!answer.isBlank()) answerMap.put(number, answer.strip());
                }
            }
        }
        return answerMap;
    }

    private String inferType(List<Map<String, String>> options, String answer) {
        if (options != null && !options.isEmpty()) {
            if (answer == null) return "single";
            if (answer.contains(",") || answer.contains("、")) return "multiple";
            return "single";
        }
        if (answer == null || answer.isBlank()) return "essay";
        String lower = answer.toLowerCase();
        if (lower.equals("true") || lower.equals("false") || lower.equals("t") || lower.equals("f")
                || answer.equals("正确") || answer.equals("错误") || answer.equals("对") || answer.equals("错") || answer.equals("是") || answer.equals("否")) {
            return "true_false";
        }
        return "fill";
    }

    private String formatQuestion(ParsedBlock block, String type, String answer) {
        StringBuilder sb = new StringBuilder();
        sb.append("---\n");
        if (type != null) sb.append("type: ").append(type).append("\n");
        if (answer != null && !answer.isBlank()) sb.append("answer: ").append(answer).append("\n");
        sb.append("---\n");
        sb.append("### 题干\n");
        sb.append(block.stem.trim()).append("\n");
        for (Map<String, String> option : block.options) {
            sb.append(option.get("key")).append(". ").append(option.get("text")).append("\n");
        }
        if (!block.analysisLines.isEmpty()) {
            sb.append("### 解析\n");
            for (String line : block.analysisLines) {
                if (!line.isBlank()) sb.append(line).append("\n");
            }
        }
        sb.append("===");
        return sb.toString();
    }

    private static String cleanAnswer(String answer) {
        if (answer == null) return null;
        return answer.strip().replaceAll("[\\s，、,]+", ",").toUpperCase();
    }

    private static double computeConfidence(int total, int completeFrontmatter, int validOptions) {
        if (total == 0) return 0.0;
        double frontmatterScore = (double) completeFrontmatter / total;
        double optionScore = (double) validOptions / Math.max(1, total);
        return (frontmatterScore + optionScore) / 2;
    }

    private static class ParsedBlock {
        final int number;
        final StringBuilder raw = new StringBuilder();
        String stem;
        final List<Map<String, String>> options = new ArrayList<>();
        String inlineAnswer;
        final List<String> analysisLines = new ArrayList<>();
        boolean inAnalysis;

        ParsedBlock(int number, String stem) {
            this.number = number;
            this.stem = stem;
        }
    }
}
