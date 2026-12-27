package com.drillnotebook.app.model;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * 压缩标识的时间线锚点：标识留在压缩发生的那一刻，而不是跟着最新内容往下漂。
 *
 * <p>锚点用「压缩开始时已有的工具行数与过程步骤段数」表达，界面据此把标识插回原位。</p>
 */
class ContextCompactionTest {
    private static final ObjectMapper JSON = new ObjectMapper();

    @Test
    void startingRecordsTheCurrentTimelinePositionAndKeepsRunningUntilSuccess() {
        var started = ContextCompaction.NONE.started(2, 1);

        assertTrue(started.running());
        assertFalse(started.completed());
        assertEquals(List.of(new ContextCompaction.Mark(2, 1, false)), started.marks());
    }

    @Test
    void successCompletesTheLatestMarkAndLeavesEarlierOnesAlone() {
        var twice = ContextCompaction.NONE.started(0, 0).succeeded(0, 0).started(3, 2).succeeded(3, 2);

        assertFalse(twice.running());
        assertTrue(twice.completed());
        assertEquals(List.of(new ContextCompaction.Mark(0, 0, true), new ContextCompaction.Mark(3, 2, true)), twice.marks());
    }

    @Test
    void endingWithoutSuccessLeavesNoMarker() {
        var failed = ContextCompaction.NONE.started(1, 1).settled();

        assertEquals(ContextCompaction.NONE, failed, "没成功的压缩不能留下标识");
    }

    @Test
    void settledKeepsCompletedAnchorsAndDropsTheRunningOne() {
        var settled = ContextCompaction.NONE.started(1, 0).succeeded(1, 0).started(4, 3).settled();

        assertFalse(settled.running());
        assertTrue(settled.completed());
        assertEquals(List.of(new ContextCompaction.Mark(1, 0, true)), settled.marks());
    }

    @Test
    void readRestoresAnchorsAndSynthesizesOneForLegacyRecords() throws Exception {
        var withMarks = ContextCompaction.read(JSON.readTree(
                "{\"running\":false,\"completed\":true,\"marks\":[{\"tools\":2,\"segments\":1,\"completed\":true}]}"));
        assertEquals(List.of(new ContextCompaction.Mark(2, 1, true)), withMarks.marks());

        var legacy = ContextCompaction.read(JSON.readTree("{\"running\":false,\"completed\":true}"));
        assertEquals(List.of(new ContextCompaction.Mark(0, 0, true)), legacy.marks(), "旧记录没有锚点时按本轮内容之前补一个");

        assertEquals(ContextCompaction.NONE, ContextCompaction.read(JSON.readTree("{\"running\":false,\"completed\":false}")));
        assertEquals(ContextCompaction.NONE, ContextCompaction.read(null));
    }
}
