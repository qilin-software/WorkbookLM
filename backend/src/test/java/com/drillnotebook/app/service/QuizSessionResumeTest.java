package com.drillnotebook.app.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.drillnotebook.app.config.DatabaseInitializer;
import com.drillnotebook.app.controller.BusinessException;
import com.drillnotebook.app.repository.QuestionRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;

class QuizSessionResumeTest {
    private final SingleConnectionDataSource dataSource = new SingleConnectionDataSource("jdbc:sqlite::memory:", true);
    private QuestionRepository questions;
    private QuizService quiz;
    private String sessionId;

    @BeforeEach
    void startQuiz() throws Exception {
        new DatabaseInitializer(dataSource).initialize();
        dataSource.getConnection().setAutoCommit(true);
        JdbcTemplate jdbc = new JdbcTemplate(dataSource);
        jdbc.update("INSERT INTO question_bank(id, name) VALUES (1, 'Bank')");
        for (long id : List.of(1L, 2L, 3L)) {
            jdbc.update("INSERT INTO question(id, bank_id, type, stem, answer) VALUES (?, 1, 'single', ?, 'A')", id, "Q" + id);
        }
        jdbc.update("INSERT INTO question_bank(id, name) VALUES (2, 'Bank B')");
        jdbc.update("INSERT INTO question(id, bank_id, type, stem, answer) VALUES (4, 2, 'single', 'Q4', 'B')");
        questions = new QuestionRepository(jdbc, new ObjectMapper());
        quiz = new QuizService(questions, null);
        sessionId = (String) quiz.start(Map.of("questionIds", List.of(2, 1), "shuffle", false)).get("sessionId");
    }

    @AfterEach
    void closeDatabase() {
        dataSource.destroy();
    }

    @Test
    void continuesAcrossRestartsWithoutReplayingAnswersOrCountingRepeatsAsExtraQuestions() {
        quiz.submit(sessionId, Map.of("questionId", 2, "userAnswer", "B"));
        quiz = new QuizService(questions, null);
        var missing = assertThrows(BusinessException.class, () ->
                quiz.submit(sessionId, Map.of("questionId", 1, "userAnswer", "A")));
        assertEquals("quiz_session_missing", missing.code());
        assertEquals(1, questions.sessionAnswers(sessionId).size());

        var result = quiz.submit(sessionId, Map.of("questionId", 1, "userAnswer", "A", "resumeQuestionIds", List.of(2, 1)));
        assertEquals(true, result.get("isCorrect"));
        assertEquals(2, quiz.summary(sessionId).get("answered"));

        quiz = new QuizService(questions, null);
        quiz.submit(sessionId, Map.of("questionId", 2, "userAnswer", "A", "resumeQuestionIds", List.of(2, 1)));
        var summary = quiz.summary(sessionId);
        assertEquals(2, summary.get("total"));
        assertEquals(3, summary.get("answered"));
        assertEquals(2L, summary.get("correct"));
        assertEquals(1L, summary.get("wrong"));
        assertEquals(List.of(2L, 1L, 2L), questions.sessionAnswers(sessionId).stream().map(a -> a.get("questionId")).toList());
    }

    @Test
    void canResumeBeforeFirstAnswerAndKeepUsingTheSameSession() {
        quiz = new QuizService(questions, null);
        quiz.submit(sessionId, Map.of("questionId", 2, "userAnswer", "A", "resumeQuestionIds", List.of(2, 1)));
        quiz.submit(sessionId, Map.of("questionId", 1, "userAnswer", "B"));
        assertEquals(2, quiz.summary(sessionId).get("answered"));
    }

    @Test
    void alternatesBetweenTwoBanksAfterRestartWithoutMixingTheirRecords() {
        quiz.submit(sessionId, Map.of("questionId", 2, "userAnswer", "A"));
        String other = (String) quiz.start(Map.of("bankId", 2)).get("sessionId");
        quiz.submit(other, Map.of("questionId", 4, "userAnswer", "A"));

        quiz = new QuizService(questions, null);
        quiz.submit(other, Map.of("questionId", 4, "userAnswer", "B", "resumeQuestionIds", List.of(4)));
        quiz.submit(sessionId, Map.of("questionId", 1, "userAnswer", "A", "resumeQuestionIds", List.of(2, 1)));
        assertThrows(IllegalArgumentException.class, () ->
                quiz.submit(other, Map.of("questionId", 1, "userAnswer", "B")));
        assertEquals(List.of(2L, 1L), questions.sessionAnswers(sessionId).stream().map(a -> a.get("questionId")).toList());
        assertEquals(List.of(4L, 4L), questions.sessionAnswers(other).stream().map(a -> a.get("questionId")).toList());
        assertEquals(2L, quiz.summary(sessionId).get("correct"));
        assertEquals(1L, quiz.summary(other).get("correct"));
        assertEquals(1L, quiz.summary(other).get("wrong"));
        assertEquals(1, quiz.summary(other).get("total"));
    }

    @Test
    void rejectsDeletedQuestionsBeforeAndAfterRestartWithoutLosingExistingRecords() {
        quiz.submit(sessionId, Map.of("questionId", 2, "userAnswer", "A"));
        new JdbcTemplate(dataSource).update("DELETE FROM question WHERE id = 1");
        assertThrows(IllegalArgumentException.class, () -> quiz.submit(sessionId, Map.of("questionId", 1, "userAnswer", "A")));
        quiz = new QuizService(questions, null);
        assertThrows(IllegalArgumentException.class, () -> quiz.submit(sessionId, Map.of(
                "questionId", 2, "userAnswer", "B", "resumeQuestionIds", List.of(2, 1))));
        assertEquals(1, questions.sessionAnswers(sessionId).size());
    }

    @Test
    void rejectsMismatchedQuestionListsBeforeWritingAndDoesNotReplaceAnActiveSession() {
        quiz.submit(sessionId, Map.of("questionId", 2, "userAnswer", "A"));
        assertThrows(IllegalArgumentException.class, () ->
                quiz.submit(sessionId, Map.of("questionId", 3, "userAnswer", "A", "resumeQuestionIds", List.of(2, 1, 3))));
        quiz = new QuizService(questions, null);
        for (List<Integer> ids : List.of(List.of(1), List.of(2, 1, 1), List.of(2, 1, 999), List.of(2, 3))) {
            assertThrows(IllegalArgumentException.class, () ->
                    quiz.submit(sessionId, Map.of("questionId", 1, "userAnswer", "A", "resumeQuestionIds", ids)));
        }
        assertThrows(IllegalArgumentException.class, () ->
                quiz.submit("invalid", Map.of("questionId", 1, "userAnswer", "A", "resumeQuestionIds", List.of(1))));
        assertEquals(1, questions.sessionAnswers(sessionId).size());
        assertEquals(0, questions.sessionAnswers("invalid").size());

        quiz.submit(sessionId, Map.of("questionId", 1, "userAnswer", "A", "resumeQuestionIds", List.of(2, 1)));
        assertThrows(IllegalArgumentException.class, () ->
                quiz.submit(sessionId, Map.of("questionId", 3, "userAnswer", "B")));
        assertEquals(2, quiz.summary(sessionId).get("answered"));
    }
}
