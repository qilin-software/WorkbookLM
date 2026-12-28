package com.drillnotebook.app.controller;

import com.drillnotebook.app.repository.BankRepository;
import com.drillnotebook.app.repository.QuestionRepository;
import com.drillnotebook.app.repository.KnowledgePointRepository;
import com.fasterxml.jackson.databind.JsonNode;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.http.HttpStatus;
import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class ImportPreviewControllerTest {
    @Autowired TestRestTemplate http;
    @Autowired BankRepository banks;
    @Autowired QuestionRepository questions;
    @Autowired KnowledgePointRepository points;
    private long bank;
    private String path;
    private static final String JSON = """
            [{"type":"fill","stem":"第一题","answer":"一"},
             {"type":"fill","stem":"","answer":"无效"},
             {"type":"fill","stem":"第三题","answer":"三"}]
            """;

    @BeforeEach void setup() {
        bank = banks.insert("预览测试", "", "manual");
        path = "/api/banks/" + bank + "/import/preview";
    }
    @AfterEach void cleanup() { banks.delete(bank); }

    private String start(String format, String content) {
        var response = http.postForEntity(path, Map.of("format", format, "mode", "rules", "content", content), JsonNode.class);
        assertEquals(HttpStatus.OK, response.getStatusCode(), response::toString);
        return path + "/" + response.getBody().required("jobId").asText();
    }

    private JsonNode ready(String url) throws Exception {
        for (int i = 0; i < 100; i++) {
            JsonNode state = http.getForObject(url, JsonNode.class);
            if (!state.path("status").asText().equals("running")) {
                assertEquals("ready", state.path("status").asText(), state::toString);
                return state;
            }
            Thread.sleep(25);
        }
        throw new AssertionError("本地解析未按时完成");
    }

    @Test void partialImportRequiresExplicitSelectionAndCanOnlyBeCommittedOnce() throws Exception {
        String url = start("json", JSON);
        var preview = ready(url);
        assertEquals(1, preview.required("errors").size());
        assertEquals(2, preview.required("items").size());
        assertTrue(questions.findByBank(bank).isEmpty());
        assertEquals(HttpStatus.BAD_REQUEST, http.postForEntity(url + "/confirm", Map.of("indices", List.of(0, 99)), String.class).getStatusCode());
        assertTrue(questions.findByBank(bank).isEmpty());
        var selection = Map.of("indices", List.of(preview.get("items").get(1).get("index").asInt()));
        JsonNode result = http.postForObject(url + "/confirm", selection, JsonNode.class);
        assertEquals(1, result.required("imported").asInt());
        assertEquals(1, result.required("failed").asInt());
        assertEquals("第三题", questions.findByBank(bank).get(0).toMap(true).get("stem"));
        assertTrue(http.postForEntity(url + "/confirm", selection, String.class).getStatusCode().is4xxClientError());
        var again = start("json", JSON);
        assertTrue(ready(again).get("items").get(1).get("duplicate").asBoolean());
        http.postForObject(again + "/cancel", Map.of(), String.class);
    }

    @Test void canceledPreviewCannotBeCommittedOrReadFromAnotherBank() throws Exception {
        String url = start("knowledge", "# 标题\n正文");
        assertEquals("标题", ready(url).get("items").get(0).get("title").asText());
        assertTrue(http.getForEntity(url.replace("/banks/" + bank, "/banks/999999"), String.class).getStatusCode().is4xxClientError());
        assertTrue(http.postForEntity(url + "/cancel", Map.of(), String.class).getStatusCode().is2xxSuccessful());
        assertTrue(http.postForEntity(url + "/confirm", Map.of("indices", List.of(0)), String.class).getStatusCode().is4xxClientError());
        assertTrue(points.findAll(bank).isEmpty());
    }

    @Test void refusesUnapprovedAiAndUnknownModes() {
        for (var mode : List.of("auto", "ai", "typo")) {
            assertEquals(HttpStatus.BAD_REQUEST, http.postForEntity(path,
                    Map.of("format", "json", "mode", mode, "content", JSON), String.class).getStatusCode());
        }
    }

    @Test void missingAnswersAreKeptUnlessExplicitlySkipped() throws Exception {
        String file = """
                [{"type":"true_false","stem":"没有答案"},{"type":"fill","stem":"有答案","answer":"12"}]
                """;
        String url = start("json", file);
        var rows = ready(url).get("items");
        assertEquals(2, rows.size());
        assertTrue(rows.get(0).path("missingAnswer").asBoolean());
        assertTrue(http.postForEntity(url + "/confirm", Map.of("indices", List.of(0), "acceptedAnswers", List.of(0)), String.class).getStatusCode().is4xxClientError());
        assertEquals(1, http.postForObject(url + "/confirm", Map.of("indices", List.of(0)), JsonNode.class).get("imported").asInt());
        assertEquals("", questions.findByBank(bank).get(0).toMap(true).get("answer"));
        var body = Map.of("format", "json", "mode", "rules", "content", file, "missingAnswerPolicy", "skip");
        var second = path + "/" + http.postForObject(path, body, JsonNode.class).get("jobId").asText();
        assertEquals(1, ready(second).get("items").size());
        var result = http.postForObject(second + "/confirm", Map.of("indices", List.of(0)), JsonNode.class);
        assertEquals(1, result.get("skipped").asInt());
        assertEquals(0, result.get("failed").asInt());
        assertEquals(2, questions.findByBank(bank).size());
    }

    @Test void rulesModeCannotGenerateAnswersEvenIfAuthorizationIsForged() {
        var body = Map.of("format", "json", "mode", "rules", "content", JSON, "missingAnswerPolicy", "generate", "allowAi", true);
        assertEquals(HttpStatus.BAD_REQUEST, http.postForEntity(path, body, String.class).getStatusCode());
    }

    @Test void directImportCountsInvalidRowsEvenIfAiIsUnavailable() {
        JsonNode result = http.postForObject(path.replace("/preview", "/json"), Map.of("content", JSON), JsonNode.class);
        assertEquals(2, result.required("imported").asInt());
        assertEquals(1, result.required("failed").asInt());
    }
}
