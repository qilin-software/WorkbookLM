package com.drillnotebook.app.service;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.drillnotebook.app.config.DatabaseInitializer;
import com.drillnotebook.app.repository.BankRepository;
import com.drillnotebook.app.repository.QuestionRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.jdbc.core.JdbcTemplate;
import org.sqlite.SQLiteDataSource;

class ImportAnswerConfirmationTest {
    @Test void onlyApprovedSuggestionsAreSaved(@TempDir Path root) throws Exception {
        var db = new SQLiteDataSource();
        db.setUrl("jdbc:sqlite:" + root.resolve("questions.db"));
        new DatabaseInitializer(db).initialize();
        var jdbc = new JdbcTemplate(db);
        var banks = new BankRepository(jdbc);
        long bank = banks.insert("预览", "", "manual");
        var mapper = new ObjectMapper();
        var questions = new QuestionRepository(jdbc, mapper);
        var ai = mock(AiService.class);
        when(ai.suggestImportAnswer(any())).thenReturn("参考一", "参考二", "无效判断值");
        var parser = new SmartQuestionParser(new MarkdownQuestionParser(), new ExportMarkdownParser(),
                new JsonQuestionParser(mapper), new PdfTextExtractor(), new PdfTextAdapter(), ai);
        var previews = new ImportPreviewService(ai, banks, questions, null, parser, new QuestionImportService(questions, parser), null);
        try {
            String id = previews.start(bank, "json", "auto", """
                    [{"type":"fill","stem":"甲"},{"type":"fill","stem":"乙","title":"标题乙"},
                     {"type":"true_false","stem":"丙"},{"type":"fill","stem":"丁","answer":"原答案"}]
                    """, true, "generate");
            var state = previews.get(bank, id);
            for (int i = 0; i < 100 && state.status().equals("running"); i++) {
                Thread.sleep(25);
                state = previews.get(bank, id);
            }
            assertEquals("ready", state.status(), state.message());
            assertEquals("参考一", state.items().get(0).suggestedAnswer());
            assertEquals("标题乙", state.items().get(1).title());
            assertTrue(state.items().get(1).detail().contains("乙"));
            assertEquals("", state.items().get(2).suggestedAnswer());
            verify(ai, times(3)).suggestImportAnswer(any());
            assertTrue(questions.findByBank(bank).isEmpty());
            assertThrows(IllegalArgumentException.class, () -> previews.confirm(bank, id, List.of(0), List.of(1)));
            previews.confirm(bank, id, List.of(0, 1, 2, 3), List.of(1));
            var answers = questions.findByBank(bank).stream().collect(Collectors.toMap(q -> q.stem, q -> q.answer));
            assertEquals(Map.of("甲", "", "乙", "参考二", "丙", "", "丁", "原答案"), answers);
            assertEquals("标题乙", questions.findByBank(bank).stream().filter(q -> q.stem.equals("乙")).findFirst().orElseThrow().title);
        } finally {
            previews.shutdown();
        }
    }
}
