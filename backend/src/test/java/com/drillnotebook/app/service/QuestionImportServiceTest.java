package com.drillnotebook.app.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.mock;

import com.drillnotebook.app.config.DatabaseInitializer;
import com.drillnotebook.app.controller.BankController;
import com.drillnotebook.app.repository.BankRepository;
import com.drillnotebook.app.repository.QuestionRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.jdbc.core.JdbcTemplate;
import org.sqlite.SQLiteDataSource;

class QuestionImportServiceTest {

    @Test
    void editImportedQuestionInPlaceWithoutLosingOptionsOrHistory(@TempDir Path root) throws Exception {
        var db = new SQLiteDataSource();
        db.setUrl("jdbc:sqlite:" + root.resolve("bank.db"));
        new DatabaseInitializer(db).initialize();
        var jdbc = new JdbcTemplate(db);
        var banks = new BankRepository(jdbc);
        long bank = banks.insert("测试题库", "", "json");
        var mapper = new ObjectMapper();
        var questions = new QuestionRepository(jdbc, mapper);
        var parser = new SmartQuestionParser(new MarkdownQuestionParser(), new ExportMarkdownParser(),
                new JsonQuestionParser(mapper), new PdfTextExtractor(), new PdfTextAdapter(), mock(AiService.class));
        var imports = new QuestionImportService(questions, parser);
        var controller = new BankController(banks, questions, imports, null);
        String json = """
                [{"type":"single","title":"旧标题","stem":"选出质数",
                  "options":[{"key":"1","text":"4\\n等于 2 × 2"},{"key":"2","text":"7"}],
                  "tags":["基础,算术"],"groupId":"材料一","orderInGroup":3}]
                """;
        assertEquals(1, imports.importJson(bank, json).imported());
        var original = controller.listQuestions(bank).get(0);
        long id = (long) original.get("id");
        assertEquals("旧标题", original.get("title"));
        questions.recordAnswer(id, "1", null, 3, "before", "ungraded", null);

        controller.updateQuestion(id, Map.of("title", "  质数  ", "stem", "下列哪个是质数？", "answer", "2", "analysis", "7 是质数"));
        var saved = controller.getQuestion(id);
        assertEquals("质数", saved.get("title"));
        assertEquals("下列哪个是质数？", saved.get("stem"));
        assertEquals("2", saved.get("answer"));
        assertEquals("7 是质数", saved.get("analysis"));
        for (String field : List.of("id", "bankId", "options", "tags", "groupId", "orderInGroup", "contentHash")) {
            assertEquals(original.get(field), saved.get(field), field);
        }
        assertEquals(1, jdbc.queryForObject("SELECT COUNT(*) FROM answer_record WHERE question_id=? AND is_correct IS NULL", Integer.class, id));
        assertEquals(1, imports.importJson(bank, json).skipped());
        assertEquals(List.of(saved), controller.listQuestions(bank));
        assertThrows(IllegalArgumentException.class, () -> controller.updateQuestion(id, Map.of("answer", "3", "title", "无效")));
        assertEquals(saved, controller.getQuestion(id));
        assertEquals("质数", controller.updateQuestion(id, Map.of("answer", "")).get("title"));
        assertNull(controller.updateQuestion(id, Map.of("title", " ")).get("title"));
        var manual = controller.createQuestion(bank, Map.of("type", "fill", "title", " 新题 ", "stem", "填空"));
        assertEquals("新题", manual.get("title"));
    }

    @Test
    void skipsNonChoiceQuestionStoredWithLegacyHash() throws Exception {
        var root = Files.createTempDirectory("question-import-test");
        SQLiteDataSource dataSource = new SQLiteDataSource();
        dataSource.setUrl("jdbc:sqlite:" + root.resolve("study.db"));
        new DatabaseInitializer(dataSource).initialize();
        JdbcTemplate jdbc = new JdbcTemplate(dataSource);
        jdbc.update("INSERT INTO question_bank(name) VALUES ('Bank')");
        long bankId = jdbc.queryForObject("SELECT id FROM question_bank", Long.class);
        QuestionRepository repository = new QuestionRepository(jdbc, new ObjectMapper());
        MarkdownQuestionParser parser = new MarkdownQuestionParser();
        String source = """
                ---
                type: fill
                title: JVM 基础
                answer: JVM
                ---
                ### 题干
                Java 虚拟机的缩写是什么？
                """;
        MarkdownQuestionParser.ParsedQuestion item = parser.parse(source).get(0);
        assertEquals("JVM 基础", item.title());
        repository.insert(bankId, item.type(), null, item.stem(), repository.optionsJson(item.options()), item.answer(), item.analysis(), item.difficulty(), repository.tagsJson(item.tags()), item.chapter(), item.groupId(), item.orderInGroup(), QuestionImportService.legacyHash(item));

        QuestionImportService service = new QuestionImportService(repository,
                new SmartQuestionParser(parser, new ExportMarkdownParser(), new JsonQuestionParser(new ObjectMapper()),
                        new PdfTextExtractor(), new PdfTextAdapter(), mock(AiService.class)));

        QuestionImportService.ImportResult result = service.importMarkdown(bankId, source);

        assertEquals(0, result.imported());
        assertEquals(1, result.skipped());
        assertEquals(0, result.failed());
        assertEquals(1, repository.findByBank(bankId).size());
    }

    @Test
    void importMarkdownParsesExportFormatViaFallback() throws Exception {
        var root = Files.createTempDirectory("question-import-export-test");
        SQLiteDataSource dataSource = new SQLiteDataSource();
        dataSource.setUrl("jdbc:sqlite:" + root.resolve("study.db"));
        new DatabaseInitializer(dataSource).initialize();
        JdbcTemplate jdbc = new JdbcTemplate(dataSource);
        jdbc.update("INSERT INTO question_bank(name) VALUES ('Bank')");
        long bankId = jdbc.queryForObject("SELECT id FROM question_bank", Long.class);
        QuestionRepository repository = new QuestionRepository(jdbc, new ObjectMapper());
        MarkdownQuestionParser parser = new MarkdownQuestionParser();

        // 导出格式：直接识别无 frontmatter 的导出格式，不调用模型
        String source = """
                # 我的题库

                ### Java 中用于定义类的关键字是什么？

                > 题型：单选；章节：Java 基础；难度：2
                > 标题：Java 语法；类声明

                A. function
                B. class
                C. struct
                D. type

                **答案：** B

                **解析：**

                Java 使用 class 关键字声明类。
                """;

        QuestionImportService service = new QuestionImportService(repository,
                new SmartQuestionParser(parser, new ExportMarkdownParser(), new JsonQuestionParser(new ObjectMapper()),
                        new PdfTextExtractor(), new PdfTextAdapter(), mock(AiService.class)));

        QuestionImportService.ImportResult result = service.importMarkdown(bankId, source);

        assertEquals(1, result.imported());
        assertEquals(0, result.skipped());
        assertEquals(0, result.failed());
        assertEquals("export-rules", result.strategy());
        assertEquals(1, repository.findByBank(bankId).size());
        assertEquals("Java 语法；类声明", repository.findByBank(bankId).get(0).title);
    }
}
