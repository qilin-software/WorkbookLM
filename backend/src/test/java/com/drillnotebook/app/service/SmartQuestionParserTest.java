package com.drillnotebook.app.service;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CancellationException;
import org.junit.jupiter.api.Test;

class SmartQuestionParserTest {
    private final AiService ai = mock(AiService.class);
    private final PdfTextExtractor pdf = mock(PdfTextExtractor.class);
    private final SmartQuestionParser parser = new SmartQuestionParser(new MarkdownQuestionParser(),
            new ExportMarkdownParser(), new JsonQuestionParser(new ObjectMapper()), pdf, new PdfTextAdapter(), ai);

    private static String fill(String stem) {
        return "{\"type\":\"fill\",\"stem\":\"" + stem + "\",\"answer\":\"ok\"}";
    }

    @Test
    void jsonKeepsOriginalNumbersEvenAfterMultipleFailures() {
        var result = parser.parse("json", "rules", "[null," + fill("two") + ", {bad}," + fill("four") + "]", null, null);
        assertEquals(List.of("two", "four"), result.items().stream().map(i -> i.question().stem()).toList());
        assertEquals(2, result.errors().size());
        assertTrue(result.errors().get(0).contains("第 1 题"));
        assertTrue(result.errors().get(1).contains("第 3 题"));
        verifyNoInteractions(ai);
    }

    @Test
    void autoOnlySendsInvalidObjectAndNeverReplacesFollowingRule() {
        String bad = "{\"type\":\"fill\",\"stem\":\"broken\"}";
        when(ai.parseQuestionsFromText(bad, "pw", "json")).thenReturn("[" + fill("fixed") + ","
                + fill("later").replace("ok", "wrong") + "]");
        var result = parser.parse("json", "auto", "[" + fill("first") + "," + bad + "," + fill("later") + "]", "pw", null);
        assertEquals("hybrid", result.strategy());
        assertEquals(List.of("rules", "ai", "rules"), result.items().stream().map(SmartQuestionParser.Item::source).toList());
        assertEquals("ok", result.items().get(2).question().answer());
        assertTrue(result.warnings().stream().anyMatch(s -> s.contains("冲突")));
        assertTrue(result.errors().isEmpty());
        verify(ai).parseQuestionsFromText(bad, "pw", "json");
    }

    @Test
    void markdownRecoversAfterBrokenBlockAndKeepsFailuresLocal() {
        String good = "---\ntype: fill\nanswer: a\n---\n### 题干\n";
        String bad = "---\ntype: single\n---\n### 题干\n坏题";
        when(ai.parseQuestionsFromText(bad, null, "markdown")).thenThrow(new IllegalArgumentException("不可用"));
        var result = parser.parse("markdown", "auto", good + "甲\n===\n" + bad + "\n" + good + "乙", null, null);
        assertEquals(List.of("甲", "乙"), result.items().stream().map(i -> i.question().stem()).toList());
        assertTrue(result.errors().get(0).contains("第 2 题"));
        verify(ai, times(2)).parseQuestionsFromText(bad, null, "markdown");
    }

    @Test
    void exportRulesDoNotRequireAi() {
        var result = parser.parse("markdown", "auto", "# bank\n### 题目\nA. 选项1\nB. 选项2\n**答案：** B", null, null);
        assertEquals("export-rules", result.strategy());
        assertEquals("B", result.items().get(0).question().answer());
        verifyNoInteractions(ai);
    }

    @Test
    void pdfUsesPrintedNumbersAndOnlySendsLowConfidenceText() {
        when(pdf.extract(new byte[]{1})).thenReturn("7. 可靠题目\nA. 一\nB. 二\n19. 残缺\n参考答案\n7. B  说明");
        when(ai.parseQuestionsFromText("19. 残缺", "pw", "pdf")).thenReturn("[]");
        var result = parser.parse("pdf", "auto", "AQ==", "pw", null);
        assertEquals(1, result.items().size());
        assertEquals("B", result.items().get(0).question().answer());
        assertTrue(result.errors().get(0).contains("第 19 题"));
        verify(ai, times(2)).parseQuestionsFromText("19. 残缺", "pw", "pdf");
    }

    @Test
    void scanStopsBeforeCallingAi() {
        when(pdf.extract(any())).thenReturn("\n  1 \n 2 ");
        var error = assertThrows(IllegalArgumentException.class, () -> parser.parse("pdf", "ai", "AQ==", null, null));
        assertTrue(error.getMessage().contains("OCR"));
        verifyNoInteractions(ai);
    }

    @Test
    void chunkRetryIsLocalAndProgressCountsOnlyCompletedBatches() {
        when(ai.importChunkChars()).thenReturn(3);
        when(ai.parseQuestionsFromText("abc", null, "markdown")).thenReturn("[" + fill("a") + "]");
        when(ai.parseQuestionsFromText("def", null, "markdown")).thenThrow(new RuntimeException("timeout"))
                .thenReturn("[" + fill("b") + "]");
        var events = new ArrayList<String>();
        var result = parser.parse("markdown", "ai", "abcdef", null, (done, total) -> events.add(done + "/" + total));
        assertEquals(List.of("0/2", "1/2", "2/2"), events);
        assertEquals(2, result.items().size());
        assertEquals("ai-fallback", result.strategy());
        verify(ai).parseQuestionsFromText("abc", null, "markdown");
        verify(ai, times(2)).parseQuestionsFromText("def", null, "markdown");
    }

    @Test
    void truncatedResponsePreservesWholeObjectsAndReportsLoss() {
        when(ai.parseQuestionsFromText("source", null, "json")).thenReturn("[" + fill("a") + ",{\"stem\":\"b\n/*__TRUNCATED_BY_MAX_TOKENS__*/");
        var result = parser.parse("json", "ai", "source", null, null);
        assertEquals(1, result.items().size());
        assertTrue(result.warnings().stream().anyMatch(w -> w.contains("截断")));
        assertFalse(result.errors().isEmpty());
    }

    @Test
    void interruptStopsFurtherCallsWithoutClearingFlag() {
        when(ai.importChunkChars()).thenReturn(3);
        when(ai.parseQuestionsFromText(anyString(), any(), anyString())).thenAnswer(invocation -> {
            Thread.currentThread().interrupt();
            throw new IllegalStateException();
        });
        try {
            assertThrows(CancellationException.class, () -> parser.parse("markdown", "ai", "abcdef", null, null));
            assertTrue(Thread.currentThread().isInterrupted());
        } finally {
            Thread.interrupted();
        }
        verify(ai).parseQuestionsFromText(anyString(), any(), anyString());
    }

    @Test
    void retryReturningOnlyTheTailDoesNotLoseCompleteQuestions() {
        when(ai.parseQuestionsFromText("source", null, "json"))
                .thenReturn("[" + fill("first") + "]\n/*__TRUNCATED_BY_MAX_TOKENS__*/")
                .thenReturn("[" + fill("second") + "]");
        var result = parser.parse("json", "ai", "source", null, null);
        assertEquals(List.of("first", "second"), result.items().stream().map(i -> i.question().stem()).toList());
        assertTrue(result.warnings().stream().anyMatch(w -> w.contains("截断")));
        assertTrue(result.errors().isEmpty());
    }

    @Test
    void keepsNumberedQuestionsTogetherAcrossBatchBoundaries() {
        String first = "1. one\nA. a\n";
        String second = "2. two\nB. b";
        when(ai.importChunkChars()).thenReturn(first.length() + 7);
        when(ai.parseQuestionsFromText(first, null, "markdown")).thenReturn("[" + fill("one") + "]");
        when(ai.parseQuestionsFromText(second, null, "markdown")).thenReturn("[" + fill("two") + "]");
        var result = parser.parse("markdown", "ai", first + second, null, null);
        assertEquals(2, result.items().size());
        assertTrue(result.errors().isEmpty());
    }

    @Test
    void truncatedInputReportsOriginalTailAndKeepsGoodRowsOffline() {
        var result = parser.parse("json", "rules", "[" + fill("good") + ", {\"type\":", null, null);
        assertEquals(1, result.items().size());
        assertTrue(result.errors().stream().anyMatch(e -> e.contains("第 2 题") && e.contains("截断")));
        verifyNoInteractions(ai);
    }
}
