package com.drillnotebook.app.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.drillnotebook.app.repository.AiConfigRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class AiServiceStructuredCallTest {
    private final AiService service = new AiService(null, null, null, new ObjectMapper(), null, null, null, null);

    @Test
    void structuredCallDisablesThinkingForQwenDashScope() {
        AiConfigRepository.ConfigRow config = new AiConfigRepository.ConfigRow(
                "custom",
                "https://dashscope.aliyuncs.com/compatible-mode/v1",
                "qwen3.6-27b",
                "enc",
                "{}",
                "{\"contextWindow\":128000,\"maxOutputTokens\":32000}"
        );
        Map<String, Object> request = service.buildChatCompletionRequest(
                config,
                List.of(Map.of("role", "user", "content", "hi")),
                new AiService.CallOptions(300, 32000, true)
        );
        assertEquals(false, request.get("enable_thinking"));
        assertEquals(32000, request.get("max_tokens"));
        @SuppressWarnings("unchecked")
        Map<String, Object> kwargs = (Map<String, Object>) request.get("chat_template_kwargs");
        assertEquals(false, kwargs.get("enable_thinking"));
    }

    @Test
    void defaultChatDoesNotForceThinkingToggle() {
        AiConfigRepository.ConfigRow config = new AiConfigRepository.ConfigRow(
                "custom",
                "https://api.openai.com/v1",
                "gpt-4o-mini",
                "enc",
                "{}",
                "{\"contextWindow\":128000,\"maxOutputTokens\":32000}"
        );
        Map<String, Object> request = service.buildChatCompletionRequest(
                config,
                List.of(Map.of("role", "user", "content", "hi")),
                new AiService.CallOptions(180, 4096, false)
        );
        assertFalse(request.containsKey("enable_thinking"));
        assertEquals(4096, request.get("max_tokens"));
    }

    @Test
    void savingSameProviderKeepsPersistedCacheFallback() throws Exception {
        String endpoint = "https://api.anthropic.com/v1";
        String model = "claude-sonnet-4-5";
        AiConfigRepository configs = mock(AiConfigRepository.class);
        AiConfigRepository.ConfigRow previous = new AiConfigRepository.ConfigRow(
                "chat", "custom", endpoint, model, null, null,
                "{\"apiFormat\":\"anthropic\",\"streaming\":true,\"cacheBreakpoints\":false}");
        when(configs.find("chat")).thenReturn(previous);
        when(configs.find("import")).thenReturn(null);
        when(configs.find("memory")).thenReturn(null);
        AiService service = new AiService(configs, null, null, new ObjectMapper(), null, null, null, null);

        service.saveConfig(TestModelLimits.config("purpose", "chat", "provider", "custom", "endpoint", endpoint,
                "model", model, "apiFormat", "anthropic", "streaming", true));

        ArgumentCaptor<String> params = ArgumentCaptor.forClass(String.class);
        verify(configs).upsert(eq("chat"), eq("custom"), eq(endpoint), eq(model), isNull(), isNull(), params.capture());
        assertTrue(params.getValue().contains("\"cacheBreakpoints\":false"));
    }

    @Test
    void supportsThinkingToggleDetectsDashScopeAndQwen() {
        assertTrue(AiService.supportsThinkingToggle(new AiConfigRepository.ConfigRow(
                "c", "https://dashscope.aliyuncs.com/compatible-mode/v1", "x", null, null, null)));
        assertTrue(AiService.supportsThinkingToggle(new AiConfigRepository.ConfigRow(
                "c", "https://api.example.com/v1", "qwen3.6-max-preview", null, null, null)));
        assertFalse(AiService.supportsThinkingToggle(new AiConfigRepository.ConfigRow(
                "c", "https://api.openai.com/v1", "gpt-4o", null, null, null)));
    }

    @Test
    void extractMessageContentIgnoresReasoningOnly() throws Exception {
        ObjectMapper mapper = new ObjectMapper();
        assertEquals("hello", AiService.extractMessageContent(mapper.readTree("{\"content\":\"hello\",\"reasoning_content\":\"think\"}")));
        assertEquals("", AiService.extractMessageContent(mapper.readTree("{\"content\":\"\",\"reasoning_content\":\"only thinking\"}")));
        assertEquals("part", AiService.extractMessageContent(mapper.readTree("{\"content\":[{\"type\":\"text\",\"text\":\"part\"}]}")));
    }

    @Test
    void httpErrorMessageSurfacesAuthDetails() {
        String message = AiService.httpErrorMessage(403, "{\"code\":\"AccessDenied\",\"message\":\"Model access denied\"}");
        assertTrue(message.contains("403"));
        assertTrue(message.contains("API Key") || message.contains("权限"));
        assertTrue(message.contains("AccessDenied") || message.contains("denied"));
    }

    @Test
    void writePlanNoteRejectsBlankTitles() {
        IllegalArgumentException error = assertThrows(
                IllegalArgumentException.class,
                () -> service.writePlanNote(Map.of("titles", List.of(), "sessionType", "quiz")));
        assertEquals("候选标题不能为空", error.getMessage());

        IllegalArgumentException missing = assertThrows(
                IllegalArgumentException.class,
                () -> service.writePlanNote(Map.of("sessionType", "quiz")));
        assertEquals("候选标题不能为空", missing.getMessage());
    }

    @Test
    void parseKnowledgePointsFromTextForwardsLevelFromJsonReply() throws Exception {
        AiConfigRepository configs = mock(AiConfigRepository.class);
        ApiKeyEncryptor encryptor = mock(ApiKeyEncryptor.class);
        AiService ai = new AiService(configs, null, encryptor, new ObjectMapper(), mock(RetrievalService.class),
                null, null, null);
        when(configs.find(AiConfigRepository.PURPOSE_IMPORT)).thenReturn(new AiConfigRepository.ConfigRow(
                "custom",
                "mock://local",
                "mock-model",
                "fake-encrypted-key",
                "{\"mode\":\"fingerprint\",\"salt\":\"s\",\"iv\":\"i\"}",
                "{\"contextWindow\":128000,\"maxOutputTokens\":32000}"));
        when(encryptor.decrypt(anyString(), anyString(), anyString(), anyString())).thenReturn("fake-api-key");
        when(encryptor.fingerprintMaterial()).thenReturn("fake-fingerprint");

        List<Map<String, Object>> points = ai.parseKnowledgePointsFromText("# 父章节\n正文\n## 子章节\n正文");

        assertEquals(2, points.size());
        // 回复含 "level":2 时必须原样透传
        assertEquals(2, points.get(0).get("level"));
        // 缺省 level 时安全回退为 1
        assertEquals(1, points.get(1).get("level"));
    }

    private AiService importService(int context, int output) {
        AiConfigRepository configs = mock(AiConfigRepository.class);
        when(configs.find(AiConfigRepository.PURPOSE_IMPORT)).thenReturn(new AiConfigRepository.ConfigRow(
                "custom", "https://example.invalid/v1", "test", "", "{}",
                "{\"authMode\":\"none\",\"contextWindow\":" + context + ",\"maxOutputTokens\":" + output + "}"));
        return new AiService(configs, null, mock(ApiKeyEncryptor.class), new ObjectMapper(), null, null, null, null);
    }

    private AiUpstreamClient upstreamFor(AiService ai) throws Exception {
        AiUpstreamClient client = mock(AiUpstreamClient.class);
        var field = AiService.class.getDeclaredField("upstreamClient");
        field.setAccessible(true);
        field.set(ai, client);
        return client;
    }

    @Test
    void importBudgetIsBoundByBothContextAndEffectiveOutput() {
        int normal = importService(128000, 32000).importChunkChars();
        assertTrue(normal > 0);
        assertEquals(normal, importService(128000, 64000).importChunkChars());
        assertTrue(importService(128000, 1024).importChunkChars() < normal);
        assertTrue(importService(34000, 32000).importChunkChars() < normal);
        assertThrows(IllegalArgumentException.class, () -> importService(2048, 2048).importChunkChars());
    }

    @Test
    void importsKeepOriginalTextFormatAndTruncationMarker() throws Exception {
        AiService ai = importService(34000, 32000);
        AiUpstreamClient client = upstreamFor(ai);
        String raw = "题".repeat(ai.importChunkChars());
        List<String> prompts = new java.util.ArrayList<>();
        when(client.call(any(), anyList(), eq(false), isNull(), eq(300))).thenAnswer(invocation -> {
            List<Map<String, Object>> messages = invocation.getArgument(1);
            prompts.add((String) messages.get(0).get("content"));
            assertEquals(raw, messages.get(1).get("content"));
            return new AiUpstreamClient.Result("{\"questions\":[", null, "length");
        });
        String legacy = ai.parseQuestionsFromText(raw, "");
        assertEquals("{\"questions\":[\n/*__TRUNCATED_BY_MAX_TOKENS__*/", legacy);
        for (String format : List.of("pdf", "json", "markdown")) {
            assertEquals(legacy, ai.parseQuestionsFromText(raw, "", format));
            String prompt = prompts.get(prompts.size() - 1);
            assertTrue(prompt.startsWith(format.toUpperCase(java.util.Locale.ROOT) + "_PARSE"));
            assertTrue(prompt.contains("禁止解题") && prompt.contains("编造答案"));
        }
        assertEquals(prompts.get(0), prompts.get(1));
    }

    @Test
    void knowledgeAllowsUntitledTextButStopsEmptyOutlinesAndReportsTruncation() throws Exception {
        AiService ai = importService(8192, 2048);
        AiUpstreamClient client = upstreamFor(ai);
        when(client.call(any(), anyList(), eq(false), isNull(), eq(300)))
                .thenReturn(new AiUpstreamClient.Result("[{\"title\":\"队列\",\"content\":\"队列先进先出\"}]", null, "stop"))
                .thenReturn(new AiUpstreamClient.Result("[{", null, "max_tokens"));
        assertThrows(IllegalArgumentException.class, () -> ai.parseKnowledgePointsFromText("# 目录\n## 子节\n标签：重点"));
        assertEquals("队列", ai.parseKnowledgePointsFromText("队列先进先出").get(0).get("title"));
        assertTrue(assertThrows(IllegalArgumentException.class,
                () -> ai.parseKnowledgePointsFromText("栈后进先出")).getMessage().contains("截断"));
    }
}
