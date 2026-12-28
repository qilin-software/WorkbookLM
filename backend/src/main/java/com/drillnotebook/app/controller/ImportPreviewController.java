package com.drillnotebook.app.controller;

import com.drillnotebook.app.service.ImportPreviewService;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/banks/{bankId}/import/preview")
public class ImportPreviewController {
    private final ImportPreviewService previews;

    public ImportPreviewController(ImportPreviewService previews) { this.previews = previews; }

    public record Request(String format, String mode, String content, boolean allowAi, String missingAnswerPolicy) {}
    public record Selection(List<Integer> indices, List<Integer> acceptedAnswers) {}

    @PostMapping
    public Map<String, String> start(@PathVariable long bankId, @RequestBody Request request) {
        return Map.of("jobId", previews.start(bankId, request.format(), request.mode(), request.content(), request.allowAi(), request.missingAnswerPolicy()));
    }

    @GetMapping("/{jobId}")
    public ImportPreviewService.State get(@PathVariable long bankId, @PathVariable String jobId) {
        return previews.get(bankId, jobId);
    }

    @PostMapping("/{jobId}/cancel")
    public Map<String, Boolean> cancel(@PathVariable long bankId, @PathVariable String jobId) {
        previews.cancel(bankId, jobId);
        return Map.of("canceled", true);
    }

    @PostMapping("/{jobId}/confirm")
    public Map<String, Object> confirm(@PathVariable long bankId, @PathVariable String jobId, @RequestBody Selection selection) {
        return previews.confirm(bankId, jobId, selection.indices(), selection.acceptedAnswers());
    }
}
