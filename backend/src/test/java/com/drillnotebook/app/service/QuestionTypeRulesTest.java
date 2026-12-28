package com.drillnotebook.app.service;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class QuestionTypeRulesTest {
    private static final List<Map<String, String>> OPTIONS = List.of(
            Map.of("key", "A", "text", "甲"),
            Map.of("key", "B", "text", "乙"));

    @Test
    void acceptsAnswersThatReferenceExistingOptions() {
        assertDoesNotThrow(() -> QuestionTypeRules.validate("single", "A", OPTIONS));
        assertDoesNotThrow(() -> QuestionTypeRules.validate("multiple", "B,A", OPTIONS));
    }

    @Test
    void emptyKeysAllowSavingButNeverGradeOrRelaxQuestionStructure() {
        for (String type : List.of("single", "multiple", "fill", "true_false")) {
            var options = QuestionTypeRules.isChoice(type) ? OPTIONS : List.<Map<String, String>>of();
            assertEquals("", QuestionTypeRules.canonicalAnswer(type, null));
            assertDoesNotThrow(() -> QuestionTypeRules.validate(type, "  ", options));
            assertNull(QuestionTypeRules.deterministicCorrect(type, "true", null));
        }
        assertThrows(IllegalArgumentException.class, () -> QuestionTypeRules.validate("single", "", OPTIONS.subList(0, 1)));
        assertThrows(IllegalArgumentException.class, () -> QuestionTypeRules.validate("multiple", "", List.of(OPTIONS.get(0), OPTIONS.get(0))));
        assertThrows(IllegalArgumentException.class, () -> QuestionTypeRules.validate("fill", "", OPTIONS));
        assertThrows(IllegalArgumentException.class, () -> QuestionTypeRules.validate("true_false", "maybe", List.of()));
        assertThrows(IllegalArgumentException.class, () -> QuestionTypeRules.deterministicCorrect("true_false", "maybe", ""));
    }

    @Test
    void rejectsMalformedChoiceStructures() {
        assertThrows(IllegalArgumentException.class, () -> QuestionTypeRules.validate("single", "Z", OPTIONS));
        assertThrows(IllegalArgumentException.class, () -> QuestionTypeRules.validate("single", "A,B", OPTIONS));
        assertThrows(IllegalArgumentException.class, () -> QuestionTypeRules.validate("single", "A", List.of(
                Map.of("key", "A", "text", "甲"), Map.of("key", "A", "text", "乙"))));
        assertThrows(IllegalArgumentException.class, () -> QuestionTypeRules.validate("single", "A", List.of(
                Map.of("key", "A", "text", ""), Map.of("key", "B", "text", "乙"))));
    }
}
