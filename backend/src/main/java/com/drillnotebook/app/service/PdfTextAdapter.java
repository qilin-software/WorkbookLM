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
    // PDF extraction may flatten a whole row (or several questions) onto one line.
    private static final Pattern INLINE_CHOICE = Pattern.compile("(?<!\\S)([A-H])[)）](?=\\s*\\S)");
    private static final Pattern NEXT_CHOICE_QUESTION = Pattern.compile("\\h+(?=\\d{1,3}[.．、]\\h*A[)）])");
    private static final Pattern SECTION = Pattern.compile(
            "(?i)^(?:[#*]+\\s*)?(?:Part\\s+[IVX]+\\s+(?:Translation|Writing|Reading Comprehension|Listening Comprehension)|Section\\s+[A-C]\\b|Passage\\s+(?:One|Two|Three)\\b|Directions\\s*:|Questions?\\s+\\d+\\s+to\\s+\\d+\\s+are based on|答案\\s*[(（]KEYS|---$)");
    private static final Pattern INLINE_SECTION = Pattern.compile(
            "(?i)\\h+(?=(?:Passage\\s+(?:One|Two|Three)\\s+Questions|Part\\s+[IVX]+\\s+(?:Translation|Writing|Reading Comprehension|Listening Comprehension)|Questions\\s+\\d+\\s+to\\s+\\d+\\s+are based on|Section\\s+[A-C]\\s+Directions:))");
    private static final Pattern READING = Pattern.compile("(?i)Questions\\s+(\\d{1,3})\\s+to\\s+(\\d{1,3})\\s+are based on the following passage[.:]?\\**\\s*");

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

    record Block(int number, String raw, String markdown, boolean answered, boolean choices, boolean reviewRequired) {}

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
            boolean noStem = block.stem.isBlank() && block.options.size() >= 2;
            if (noStem) block.stem = "第 " + block.number + " 题（原文仅有选项，需结合听力或原题作答）";
            if (!block.passage.isBlank()) block.stem += "\n\n【阅读材料】\n" + block.passage;
            String type = inferType(block.options, answer);
            result.add(new Block(block.number, raw, formatQuestion(block, type, answer),
                    answer != null && !answer.isBlank(), block.options.size() >= 2, noStem || block.reviewRequired));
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
        String normalized = NEXT_CHOICE_QUESTION.matcher(text).replaceAll("\n");
        normalized = INLINE_SECTION.matcher(normalized).replaceAll("\n");
        String[] lines = normalized.split("\n");
        ParsedBlock current = null;
        int from = -1, to = -1;
        StringBuilder passage = new StringBuilder();
        boolean collect = false;
        boolean matching = false;
        boolean inReferenceSection = false;
        for (String line : lines) {
            if (REFERENCE_SECTION.matcher(line).find()) {
                inReferenceSection = true;
                if (current != null) { blocks.add(current); current = null; }
                continue;
            }
            if (inReferenceSection) continue;
            String heading = line.strip();
            if (SECTION.matcher(heading).find()) {
                if (current != null) { blocks.add(current); current = null; }
                passage.setLength(0);
                from = to = -1;
                Matcher reading = READING.matcher(heading);
                collect = reading.find();
                matching = false;
                if (collect) {
                    from = Integer.parseInt(reading.group(1));
                    to = Integer.parseInt(reading.group(2));
                    passage.append(heading.substring(reading.end()));
                }
                continue;
            }
            if (heading.matches("(?i)\\**Statements:\\**")) matching = true;
            Matcher numberMatcher = QUESTION_NUMBER.matcher(line);
            if (numberMatcher.find()) {
                if (current != null) blocks.add(current);
                int number = Integer.parseInt(numberMatcher.group(1));
                String stem = line.substring(numberMatcher.end()).trim();
                collect = false;
                current = new ParsedBlock(number, "");
                if (number >= from && number <= to) current.passage = passage.toString().strip();
                current.reviewRequired = matching;
                appendContent(current, stem);
                current.raw.append(line).append('\n');
            } else if (collect) {
                if (!heading.isBlank()) passage.append('\n').append(heading);
            } else if (current != null) {
                current.raw.append(line).append('\n');
                String clean = line.strip();
                Matcher answer = ANSWER_MARKER.matcher(clean);
                Matcher analysis = ANALYSIS_PREFIX.matcher(clean);

                if (answer.matches()) {
                    current.inlineAnswer = answer.group(1).strip();
                } else if (analysis.matches()) {
                    current.inAnalysis = true;
                    current.analysisLines.add(analysis.group(1).strip());
                } else if (current.inAnalysis) {
                    current.analysisLines.add(clean);
                } else {
                    appendContent(current, clean);
                }
            }
        }
        if (current != null) blocks.add(current);
        return blocks;
    }

    private static void appendContent(ParsedBlock block, String line) {
        if (line.isBlank()) return;
        Matcher marker = INLINE_CHOICE.matcher(line);
        int start = 0;
        int expected = block.options.size();
        while (marker.find()) {
            if (marker.group(1).charAt(0) != 'A' + expected) continue;
            if (expected == 0 && marker.start() > 0 && !line.matches(".*\\sB[)）].*")) {
                if (!line.substring(0, marker.start()).strip().matches(".*[?？:：]$")) continue;
            }
            if (marker.start() > start) appendText(block, line.substring(start, marker.start()).strip());
            addOption(block, marker.group(1), "");
            start = marker.end();
            expected++;
        }
        if (start > 0) {
            appendText(block, line.substring(start).strip());
        } else {
            Matcher option = OPTION.matcher(line);
            if (option.matches()) addOption(block, option.group(1).toUpperCase(), option.group(2).strip());
            else appendText(block, line);
        }
    }

    private static void addOption(ParsedBlock block, String key, String text) {
        Map<String, String> item = new LinkedHashMap<>();
        item.put("key", key);
        item.put("text", text);
        block.options.add(item);
    }

    private static void appendText(ParsedBlock block, String text) {
        if (text.isEmpty()) return;
        if (block.options.isEmpty()) block.stem += (block.stem.isEmpty() ? "" : "\n") + text;
        else {
            var last = block.options.get(block.options.size() - 1);
            last.put("text", (last.get("text") + " " + text).strip());
        }
    }

    private Map<Integer, String> scanReferenceAnswers(String text) {
        Map<Integer, String> answerMap = new LinkedHashMap<>();
        String normalized = NEXT_CHOICE_QUESTION.matcher(text).replaceAll("\n");
        normalized = INLINE_SECTION.matcher(normalized).replaceAll("\n");
        String[] lines = normalized.split("\n");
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
        boolean reviewRequired;
        String passage = "";

        ParsedBlock(int number, String stem) {
            this.number = number;
            this.stem = stem;
        }
    }
}
