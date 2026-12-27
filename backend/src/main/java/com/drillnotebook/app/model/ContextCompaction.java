package com.drillnotebook.app.model;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.List;

/**
 * Progress is transient; completed is set only after a validated checkpoint was published.
 *
 * <p>每次压缩都在本轮过程时间线上留一个锚点：压缩开始时已经有多少工具行与过程步骤段。
 * 界面按锚点把标识插回原位，之后产出的步骤排在它下面，而不是让标识一直跟着最新内容往下漂。</p>
 */
public record ContextCompaction(boolean running, boolean completed, List<Mark> marks) {
    /** 压缩开始那一刻的时间线位置：已有的工具行数与过程步骤段数。 */
    public record Mark(int tools, int segments, boolean completed) {}

    public static final ContextCompaction NONE = new ContextCompaction(false, false, List.of());

    public ContextCompaction {
        marks = List.copyOf(marks);
    }

    public ContextCompaction withRunning(boolean value) { return new ContextCompaction(value, completed, marks); }

    /** 一次压缩开始：记下当前时间线位置，运行中不冒充完成。 */
    public ContextCompaction started(int tools, int segments) {
        var next = new ArrayList<>(marks);
        next.add(new Mark(Math.max(0, tools), Math.max(0, segments), false));
        return new ContextCompaction(true, completed, next);
    }

    /** 检查点发布成功：把最近一次压缩标成完成；没有锚点时按当前时间线位置补一个。 */
    public ContextCompaction succeeded(int tools, int segments) {
        var next = new ArrayList<>(marks);
        if (next.isEmpty()) {
            next.add(new Mark(Math.max(0, tools), Math.max(0, segments), true));
        } else {
            Mark last = next.remove(next.size() - 1);
            next.add(new Mark(last.tools(), last.segments(), true));
        }
        return new ContextCompaction(false, true, next);
    }

    /** 结束运行只清进度：没成功的压缩不留标识，成功的锚点原样保留。 */
    public ContextCompaction settled() {
        return new ContextCompaction(false, completed, marks.stream().filter(Mark::completed).toList());
    }

    public static ContextCompaction read(JsonNode node) {
        if (node == null || !node.isObject() || !node.path("completed").isBoolean() || !node.path("completed").booleanValue()) {
            return NONE;
        }
        List<Mark> marks = new ArrayList<>();
        for (JsonNode mark : node.path("marks")) {
            if (mark.isObject() && mark.path("tools").isInt() && mark.path("segments").isInt()) {
                marks.add(new Mark(mark.path("tools").asInt(), mark.path("segments").asInt(),
                        mark.path("completed").asBoolean(false)));
            }
        }
        // 旧记录只有完成事实、没有锚点：按「本轮内容之前」补一个，重载历史后标识不会消失。
        if (marks.isEmpty()) marks.add(new Mark(0, 0, true));
        return new ContextCompaction(false, true, marks);
    }
}
