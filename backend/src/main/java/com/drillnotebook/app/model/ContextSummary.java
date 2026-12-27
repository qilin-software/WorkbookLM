package com.drillnotebook.app.model;

import java.util.List;

/**
 * The structured summary stored by continuation-v2 checkpoints. New checkpoints store summary text directly;
 * this type only reads old checkpoints and renders them into the same sections.
 */
public record ContextSummary(String goal, List<String> constraints, List<String> decisions,
                             List<String> completed, List<String> pending, List<String> unknown,
                             List<String> sources, List<String> receipts) {
    public ContextSummary {
        if (goal == null || goal.isBlank() || goal.length() > 4096) throw new IllegalArgumentException("摘要目标缺失或过长");
        constraints = check(constraints); decisions = check(decisions); completed = check(completed);
        pending = check(pending); unknown = check(unknown); sources = check(sources, 512); receipts = check(receipts, 1024);
    }
    private static List<String> check(List<String> values) {
        return check(values, 64);
    }
    private static List<String> check(List<String> values, int limit) {
        if (values == null || values.size() > limit || values.stream().anyMatch(v -> v == null || v.isBlank() || v.length() > 4096)
                || values.stream().distinct().count() != values.size())
            throw new IllegalArgumentException("摘要字段缺失或超过安全范围");
        return List.copyOf(values);
    }

    /** Renders the sections of the current summary layout. Source keys and receipts live in the checkpoint's coverage and retained state, not in the text. */
    public String toText() {
        var text = new StringBuilder("## 目标\n").append(goal.strip()).append('\n');
        section(text, "## 约束与偏好", constraints);
        text.append("\n## 进展\n");
        list(text, "### 已完成", completed);
        list(text, "### 进行中", pending);
        list(text, "### 失败或未知", unknown);
        section(text, "## 关键决定", decisions);
        return text.toString().strip();
    }

    private static void section(StringBuilder text, String heading, List<String> items) {
        text.append('\n');
        list(text, heading, items);
    }

    private static void list(StringBuilder text, String heading, List<String> items) {
        text.append(heading).append('\n');
        if (items.isEmpty()) text.append("- （无）\n");
        else for (String item : items) text.append("- ").append(item.strip()).append('\n');
    }
}
