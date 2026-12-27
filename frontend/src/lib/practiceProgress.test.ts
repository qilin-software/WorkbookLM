import { beforeEach, describe, expect, it } from 'vitest';
import {
  LS_KNOWLEDGE_PROGRESS,
  LS_QUIZ_PROGRESS,
  LS_STUDY_PROGRESS,
  clearAllPracticeProgress,
  clearKnowledgeMemorizeProgress,
  clearQuizProgress,
  clearStudyProgress,
  loadKnowledgeMemorizeProgress,
  loadQuizProgress,
  loadStudyProgress,
  saveKnowledgeMemorizeProgress,
  saveQuizProgress,
  saveStudyProgress
} from './practiceProgress';
import { buildCurveQueue, DEFAULT_SESSION_CURVE_CONFIG } from './sessionCurve';

beforeEach(() => {
  localStorage.clear();
});

describe('practiceProgress', () => {
  it('round-trips quiz progress snapshot and clamps out-of-range index', () => {
    const queue = buildCurveQueue([11, 22]);
    saveQuizProgress({
      bankId: 7,
      selectedQuestionIds: [11, 22],
      session: {
        sessionId: 'session-301',
        questions: [
          { id: 11, bankId: 7, type: 'true_false', stem: 'Q1', options: [] },
          { id: 22, bankId: 7, type: 'fill', stem: 'Q2', options: [] }
        ]
      },
      curveQueue: queue,
      curveStates: {},
      curveConfig: DEFAULT_SESSION_CURVE_CONFIG,
      index: 99,
      answerStates: {
        [queue[0].entryId]: {
          selected: ['true'],
          textAnswer: '',
          result: { isCorrect: false, correctAnswer: 'false', analysis: '解析' }
        }
      }
    });

    const loaded = loadQuizProgress();
    expect(loaded).not.toBeNull();
    expect(loaded?.bankId).toBe(7);
    expect(loaded?.index).toBe(1);
    expect(loaded?.answerStates[queue[0].entryId]?.result.isCorrect).toBe(false);

    clearQuizProgress();
    expect(loadQuizProgress()).toBeNull();
  });

  it('rejects corrupt or inconsistent quiz snapshots cleanly', () => {
    localStorage.setItem(LS_QUIZ_PROGRESS, '{bad json');
    expect(loadQuizProgress()).toBeNull();

    localStorage.setItem(
      LS_QUIZ_PROGRESS,
      JSON.stringify({
        version: 1,
        session: { sessionId: 1, questions: [{ id: 1, bankId: 1, type: 'fill', stem: 'q', options: [] }] },
        curveQueue: [{ entryId: 'e1', resourceId: 999, attempt: 0, round: 0 }],
        index: 0
      })
    );
    expect(loadQuizProgress()).toBeNull();
  });

  it('round-trips study and knowledge memorize snapshots and clears all', () => {
    const studyQueue = buildCurveQueue([5, 6], 2);
    saveStudyProgress({
      bankId: 2,
      sessionIds: [5, 6],
      curveQueue: studyQueue,
      curveStates: {},
      curveLoops: 2,
      curveConfig: { ...DEFAULT_SESSION_CURVE_CONFIG, loops: 2 },
      index: 2,
      remembered: [5],
      reviewAgain: [6],
      submittedRatings: [[5, true], [6, false]]
    });

    const kpQueue = buildCurveQueue([10, 20]);
    saveKnowledgeMemorizeProgress({
      bankId: 3,
      sessionIds: [10, 20],
      curveQueue: kpQueue,
      curveStates: {},
      curveLoops: 1,
      curveConfig: DEFAULT_SESSION_CURVE_CONFIG,
      index: 1,
      submittedRatings: [[10, true]]
    });

    expect(loadStudyProgress()?.index).toBe(2);
    expect(loadStudyProgress()?.submittedRatings).toEqual([[5, true], [6, false]]);
    expect(loadKnowledgeMemorizeProgress()?.index).toBe(1);
    expect(loadKnowledgeMemorizeProgress()?.bankId).toBe(3);

    clearStudyProgress();
    expect(localStorage.getItem(LS_STUDY_PROGRESS)).toBeNull();
    clearKnowledgeMemorizeProgress();
    expect(localStorage.getItem(LS_KNOWLEDGE_PROGRESS)).toBeNull();

    saveStudyProgress({
      bankId: 2,
      sessionIds: [5],
      curveQueue: buildCurveQueue([5]),
      curveStates: {},
      curveLoops: 1,
      curveConfig: DEFAULT_SESSION_CURVE_CONFIG,
      index: 0,
      remembered: [],
      reviewAgain: [],
      submittedRatings: []
    });
    clearAllPracticeProgress();
    expect(loadStudyProgress()).toBeNull();
  });
});
