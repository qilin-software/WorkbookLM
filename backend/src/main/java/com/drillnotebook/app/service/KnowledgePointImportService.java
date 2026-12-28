package com.drillnotebook.app.service;

import com.drillnotebook.app.repository.KnowledgePointRepository;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CancellationException;
import java.util.function.BiConsumer;
import org.springframework.stereotype.Service;

@Service
public class KnowledgePointImportService {
    private final KnowledgePointRepository points;
    private final AiService aiService;

    public KnowledgePointImportService(KnowledgePointRepository points, AiService aiService) {
        this.points = points;
        this.aiService = aiService;
    }

    record Preview(List<Section> sections, List<String> errors, List<String> warnings, String strategy) {}

    public Map<String, Object> importMarkdown(Long bankId, String source) {
        Preview preview = preview(source, "auto", null);
        if (!preview.errors().isEmpty()) throw new IllegalArgumentException(String.join("；", preview.errors()));
        return saveSections(bankId, preview.sections(), preview.strategy());
    }

    Preview preview(String source, String mode, BiConsumer<Integer, Integer> progress) {
        String strategy = mode == null || mode.isBlank() ? "auto" : mode.strip().toLowerCase(java.util.Locale.ROOT);
        if (!List.of("rules", "auto", "ai").contains(strategy)) throw new IllegalArgumentException("未知知识点导入模式");
        checkCancelled();
        try {
            requireBody(source);
        } catch (IllegalArgumentException error) {
            return new Preview(List.of(), List.of(error.getMessage()), List.of(), strategy);
        }
        List<String> warnings = new ArrayList<>();
        if (!strategy.equals("ai")) {
            List<Section> parsed = null;
            try {
                parsed = parse(source);
            } catch (IllegalArgumentException error) {
                if (strategy.equals("rules")) return new Preview(List.of(), List.of(error.getMessage()), List.of(), "rules");
                strategy = "ai-fallback";
                warnings.add(error.getMessage() + "，已转用 AI 解析");
            }
            if (parsed != null) {
                report(progress, 1, 1);
                return new Preview(parsed, List.of(), List.of(), "rules");
            }
        }

        List<String> chunks;
        String prefix = strategy.equals("ai-fallback") ? "规则解析失败且 AI 兜底不可用：" : "";
        try {
            chunks = splitChunks(source, aiService.importChunkChars());
        } catch (IllegalArgumentException | ChatTurnRejectException error) {
            return new Preview(List.of(), List.of(prefix + error.getMessage()), warnings, strategy);
        }
        List<Section> sections = new ArrayList<>();
        List<String> errors = new ArrayList<>();
        if (chunks.size() > 1) warnings.add("已分为 " + chunks.size() + " 块解析，请核对跨块的标题和正文衔接");
        report(progress, 0, chunks.size());
        for (int i = 0; i < chunks.size(); i++) {
            checkCancelled();
            try {
                List<Section> block = aiService.parseKnowledgePointsFromText(chunks.get(i)).stream()
                        .map(KnowledgePointImportService::toSection).toList();
                if (block.stream().noneMatch(section -> !section.content().isBlank())) {
                    throw new IllegalArgumentException("AI 未返回含正文的知识点");
                }
                sections.addAll(block);
            } catch (IllegalArgumentException | ChatTurnRejectException error) {
                errors.add(prefix + "第 " + (i + 1) + "/" + chunks.size() + " 块：" + error.getMessage());
            }
            report(progress, i + 1, chunks.size());
        }
        return new Preview(rebuildPaths(sections), errors, warnings, strategy);
    }

    private static void report(BiConsumer<Integer, Integer> progress, int done, int total) {
        checkCancelled();
        if (progress != null) progress.accept(done, total);
        checkCancelled();
    }

    private static void checkCancelled() {
        if (Thread.currentThread().isInterrupted()) throw new CancellationException("知识点导入已取消");
    }

    // 优先在标题、空行或换行处分块；超长单行不切开 UTF-16 代理对。
    private static List<String> splitChunks(String source, int limit) {
        if (limit <= 0 || source.length() <= limit) return List.of(source);
        List<String> chunks = new ArrayList<>();
        for (int start = 0; start < source.length();) {
            checkCancelled();
            int end = start + Math.min(limit, source.length() - start);
            if (end < source.length()) {
                String window = source.substring(start, end);
                int boundary = window.lastIndexOf("\n#") + 1;
                if (boundary == 0) {
                    int paragraph = window.lastIndexOf("\n\n");
                    boundary = paragraph >= 0 ? paragraph + 2 : window.lastIndexOf('\n') + 1;
                }
                if (boundary > 0 && hasBody(window.substring(0, boundary))) end = start + boundary;
                else if (Character.isHighSurrogate(source.charAt(end - 1))) end--;
                if (end <= start) throw new IllegalArgumentException("分块预算不足，无法保留完整字符");
            }
            String chunk = source.substring(start, end);
            if (!chunk.isBlank()) chunks.add(chunk);
            start = end;
        }
        return chunks;
    }

    Map<String, Object> save(long bankId, List<Section> sections, String strategy) {
        return saveSections(bankId, sections, strategy);
    }

    private Map<String, Object> saveSections(Long bankId, List<Section> sections, String strategy) {
        int imported = 0;
        List<String> errors = new ArrayList<>();
        for (int index = 0; index < sections.size(); index++) {
            Section section = sections.get(index);
            try {
                points.insert(bankId, section.title(), section.content(), section.category(), section.tags(), section.headingPath(), List.of());
                imported++;
            } catch (Exception error) {
                errors.add("第 " + (index + 1) + " 个知识点：" + (error.getMessage() == null ? "导入失败" : error.getMessage()));
            }
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("imported", imported);
        result.put("failed", errors.size());
        result.put("errors", errors);
        result.put("strategy", strategy);
        return result;
    }

    private static Section toSection(Map<String, Object> item) {
        String title = stringOr(item.get("title"), null);
        if (title == null || title.isBlank()) throw new IllegalArgumentException("AI 返回的知识点缺少 title");
        String content = stringOr(item.get("content"), "");
        String category = stringOr(item.get("category"), null);
        List<String> tags = item.get("tags") instanceof List<?> list
                ? list.stream().map(String::valueOf).map(String::trim).filter(s -> !s.isBlank()).toList()
                : List.of();
        int level = 1;
        Object levelValue = item.get("level");
        if (levelValue instanceof Number number) level = Math.max(1, Math.min(6, number.intValue()));
        return new Section(title.trim(), content.trim(), category, tags, List.of(), level);
    }

    private static String stringOr(Object value, String fallback) {
        if (value == null) return fallback;
        String text = String.valueOf(value).trim();
        return text.isBlank() ? fallback : text;
    }

    /**
     * 按 level 重建 AI 兜底结果的 headingPath（不含自身的祖先标题链）。
     * 输入是带 level 的扁平 Section 列表；用栈模拟文档标题层级，
     * 遇到同级或更浅标题时弹出栈顶，新节点的 headingPath = 弹出后的栈内容。
     */
    static List<Section> rebuildPaths(List<Section> sections) {
        List<String> stackTitles = new ArrayList<>();
        List<Integer> stackLevels = new ArrayList<>();
        List<Section> result = new ArrayList<>();
        for (Section section : sections) {
            int level = Math.max(1, Math.min(6, section.level()));
            while (!stackLevels.isEmpty() && stackLevels.get(stackLevels.size() - 1) >= level) {
                stackLevels.remove(stackLevels.size() - 1);
                stackTitles.remove(stackTitles.size() - 1);
            }
            result.add(new Section(section.title(), section.content(), section.category(), section.tags(), new ArrayList<>(stackTitles), level));
            stackLevels.add(level);
            stackTitles.add(section.title());
        }
        return result;
    }

    static void requireBody(String source) {
        if (source == null || source.isBlank()) throw new IllegalArgumentException("Markdown 内容为空");
        if (!hasBody(source)) throw new IllegalArgumentException("知识点内容不能为空：未找到任何正文");
    }

    private static boolean hasBody(String source) {
        return source.lines().map(String::strip).anyMatch(line -> !line.isEmpty() && headingDepth(line) == 0
                && !line.matches("(?i)^(分类：|标签：|category:|tags:).*$"));
    }

    static List<Section> parse(String source) {
        if (source == null || source.isBlank()) throw new IllegalArgumentException("Markdown 内容为空");
        String normalized = source.replace("\r\n", "\n").replace('\r', '\n');
        List<Section> result = new ArrayList<>();
        List<String> stackTitles = new ArrayList<>();
        List<Integer> stackLevels = new ArrayList<>();
        List<String> body = new ArrayList<>();
        List<String> preamble = new ArrayList<>();
        String title = null;
        String sectionCategory = null;
        int sectionLevel = 0;
        for (String line : normalized.split("\n", -1)) {
            int depth = headingDepth(line);
            if (depth > 0) {
                if (line.substring(depth).isBlank()) continue;
                // 关闭上一个标题：headingPath = 栈中除自己外的祖先链
                if (title != null) {
                    List<String> path = stackTitles.size() > 1
                            ? stackTitles.subList(0, stackTitles.size() - 1)
                            : List.of();
                    result.add(section(title, body, sectionCategory, new ArrayList<>(path), sectionLevel));
                }
                // 弹出 >= 当前深度的祖先（结束它们的章节）
                while (!stackLevels.isEmpty() && stackLevels.get(stackLevels.size() - 1) >= depth) {
                    stackLevels.remove(stackLevels.size() - 1);
                    stackTitles.remove(stackTitles.size() - 1);
                }
                // 新章节的继承分类 = 最近的祖先标题
                sectionCategory = stackTitles.isEmpty() ? null : stackTitles.get(stackTitles.size() - 1);
                sectionLevel = depth;
                title = line.substring(depth).strip();
                body = new ArrayList<>();
                // 文档前言归入第一个标题
                if (result.isEmpty() && !preamble.isEmpty()) {
                    body.addAll(preamble);
                    preamble.clear();
                }
                stackLevels.add(depth);
                stackTitles.add(title);
            } else if (title != null) {
                body.add(line);
            } else {
                preamble.add(line);
            }
        }
        if (title != null) {
            List<String> path = stackTitles.size() > 1
                    ? stackTitles.subList(0, stackTitles.size() - 1)
                    : List.of();
            result.add(section(title, body, sectionCategory, new ArrayList<>(path), sectionLevel));
        }
        if (result.isEmpty()) throw new IllegalArgumentException("未找到任何 Markdown 标题，请检查格式");
        boolean anyContent = result.stream().anyMatch(section -> !section.content().isBlank());
        if (!anyContent) throw new IllegalArgumentException("知识点内容不能为空：未找到任何正文");
        return result;
    }

    private static int headingDepth(String line) {
        if (line == null || line.isEmpty() || line.charAt(0) != '#') return 0;
        int depth = 0;
        while (depth < line.length() && line.charAt(depth) == '#') depth++;
        if (depth > 6 || (depth < line.length() && !Character.isWhitespace(line.charAt(depth)))) return 0;
        return depth;
    }

    private static Section section(String title, List<String> lines, String inheritedCategory, List<String> headingPath, int level) {
        String category = null;
        List<String> tags = List.of();
        List<String> content = new ArrayList<>();
        for (String line : lines) {
            String trimmed = line.trim();
            if (trimmed.startsWith("分类：")) category = trimmed.substring(3).trim();
            else if (trimmed.toLowerCase().startsWith("category:")) category = trimmed.substring("category:".length()).trim();
            else if (trimmed.startsWith("标签：")) tags = splitTags(trimmed.substring(3));
            else if (trimmed.toLowerCase().startsWith("tags:")) tags = splitTags(trimmed.substring("tags:".length()));
            else content.add(line);
        }
        if (category == null) category = inheritedCategory;
        String markdown = String.join("\n", content).trim();
        return new Section(title, markdown, category, tags, List.copyOf(headingPath), level);
    }

    private static List<String> splitTags(String value) {
        return Arrays.stream(value.split("[,，]")).map(String::trim).filter(item -> !item.isBlank()).toList();
    }

    record Section(String title, String content, String category, List<String> tags, List<String> headingPath, int level) {}
}
