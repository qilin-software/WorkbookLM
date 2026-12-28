package com.drillnotebook.app.service;

import org.springframework.stereotype.Service;

@Service
public class PdfImportService {
    private final QuestionImportService imports;

    public PdfImportService(QuestionImportService imports) { this.imports = imports; }

    public QuestionImportService.ImportResult importPdf(long bankId, String content, boolean forceAi, String masterPassword) {
        return imports.importSource(bankId, "pdf", content, forceAi ? "ai" : "auto", masterPassword);
    }
}
