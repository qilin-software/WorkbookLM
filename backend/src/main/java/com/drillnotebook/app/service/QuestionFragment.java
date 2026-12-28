package com.drillnotebook.app.service;

import com.drillnotebook.app.service.MarkdownQuestionParser.ParsedQuestion;
import java.util.concurrent.CancellationException;
import java.util.function.Supplier;

/** 原题号用于诊断，列表位置用于合并（试卷的不同章节可能重复编号）。 */
record QuestionFragment(int number, String raw, ParsedQuestion question, String error, boolean reviewRequired) {
    QuestionFragment(int number, String raw, ParsedQuestion question, String error) {
        this(number, raw, question, error, false);
    }

    static QuestionFragment parse(int number, String raw, Supplier<ParsedQuestion> parse) {
        checkCancelled();
        try {
            return new QuestionFragment(number, raw, parse.get(), null);
        } catch (IllegalArgumentException ex) {
            return failed(number, raw, ex.getMessage());
        }
    }

    static QuestionFragment failed(int number, String raw, String reason) {
        String prefix = "第 " + number + " 题";
        String message = reason == null ? "解析失败" : reason;
        return new QuestionFragment(number, raw, null, message.startsWith(prefix) ? message : prefix + "：" + message);
    }

    static void checkCancelled() {
        if (Thread.currentThread().isInterrupted()) throw new CancellationException("题库解析已取消");
    }
}
