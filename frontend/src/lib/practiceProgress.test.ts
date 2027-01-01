import { beforeEach, describe, expect, it } from 'vitest';
import {
  LS_KNOWLEDGE_PROGRESS,
  LS_QUIZ_PROGRESS,
  LS_STUDY_PROGRESS,
  activateQuizProgress,
  clearAllPracticeProgress,
  clearKnowledgeMemorizeProgress,
  clearQuizProgress,
  clearStudyProgress,
  listQuizProgress,
  loadKnowledgeMemorizeProgress,
  loadQuizDrafts,
  loadQuizProgress,
  loadStudyProgress,
  saveKnowledgeMemorizeProgress,
  saveQuizDrafts,
  saveQuizProgress,
  saveStudyProgress
} from './practiceProgress';
import { buildCurveQueue, DEFAULT_SESSION_CURVE_CONFIG } from './sessionCurve';

function quizProgress(sessionId: string, bankId: number, ids: number[], index: number) {
  return {
    bankId,
    selectedQuestionIds: ids,
    session: {
      sessionId,
      questions: ids.map(id => ({ id, bankId, type: 'fill' as const, stem: 'Q' + id, options: [] }))
    },
    index,
    curveQueue: buildCurveQueue(ids),
    curveStates: {},
    curveConfig: DEFAULT_SESSION_CURVE_CONFIG,
    answerStates: {}
  };
}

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

  it('先开 B 库仍保留旧版 A 库进度，按题目纠正旧版误写的题库与选题', () => {
    const original = quizProgress('old', 1, [12, 11], 1);
    localStorage.setItem(LS_QUIZ_PROGRESS, JSON.stringify({
      ...original, version: 1, savedAt: 6, bankId: 2, selectedQuestionIds: [21]
    }));
    expect(loadQuizProgress({ bankId: 2 })).toBeNull();
    expect(saveQuizProgress(quizProgress('other', 2, [21], 0))).toBe(true);
    expect(listQuizProgress().map(item => item.sessionId)).toEqual(['other', 'old']);
    expect(loadQuizProgress()).toMatchObject({ bankId: 2, index: 0 });
    expect(activateQuizProgress('old')).toBe(true);
    expect(loadQuizProgress()).toMatchObject({ bankId: 1, selectedQuestionIds: [12, 11], index: 1 });
    expect(saveQuizProgress({ ...original, index: 0 })).toBe(true);
    expect(loadQuizProgress({ sessionId: 'other' })?.bankId).toBe(2);
    clearQuizProgress('old');
    expect(loadQuizProgress()).toBeNull();
    expect(loadQuizProgress({ bankId: 2 })?.session.sessionId).toBe('other');
    expect(localStorage.getItem(LS_QUIZ_PROGRESS)).toBeNull();
  });

  it('没有保存曲线配置的旧进度仍按单轮恢复', () => {
    localStorage.setItem('session.quizCurveConfig', JSON.stringify({ ...DEFAULT_SESSION_CURVE_CONFIG, loops: 5 }));
    localStorage.setItem(LS_QUIZ_PROGRESS, JSON.stringify({ ...quizProgress('old', 1, [11], 0), version: 1, curveConfig: undefined }));
    expect(loadQuizProgress()?.curveConfig).toMatchObject({ loops: 1, strategy: 'gap' });
  });

  it('同库多轮按最近使用、指定编号或选题顺序查找，结束一轮不影响其余进度', () => {
    saveQuizProgress(quizProgress('one', 1, [11, 12], 1));
    saveQuizProgress(quizProgress('two', 1, [12, 11], 0));
    saveQuizProgress(quizProgress('three', 2, [21], 0));
    expect(loadQuizProgress({ bankId: 1 })?.session.sessionId).toBe('two');
    expect(loadQuizProgress({ bankId: 1, questionIds: [11, 12] })?.session.sessionId).toBe('one');
    expect(loadQuizProgress({ bankId: 1, questionIds: [11] })).toBeNull();
    expect(loadQuizProgress({ bankId: 2, sessionId: 'one' })).toBeNull();
    clearQuizProgress('two');
    expect(loadQuizProgress({ bankId: 1 })?.index).toBe(1);
    expect(loadQuizProgress()?.session.sessionId).toBe('three');
    clearAllPracticeProgress();
    expect(listQuizProgress()).toEqual([]);
    expect(loadQuizProgress({ sessionId: 'one' })).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it('批量清理兼容旧版存档，空选择不清空，未选中的当前练习和草稿可继续读取', () => {
    localStorage.setItem(LS_QUIZ_PROGRESS, JSON.stringify({ ...quizProgress('old', 1, [11], 0), version: 1 }));
    saveQuizProgress(quizProgress('other', 1, [11], 0));
    saveQuizProgress(quizProgress('active', 2, [21], 0));
    const draft = { q1: { selected: [], textAnswer: '16' } };
    for (const id of ['old', 'other', 'active']) saveQuizDrafts(id, draft);
    clearQuizProgress([]);
    expect(listQuizProgress()).toHaveLength(3);
    clearQuizProgress(['old', 'other']);
    expect(localStorage.getItem(LS_QUIZ_PROGRESS)).toBeNull();
    expect(localStorage.getItem(`${LS_QUIZ_PROGRESS}.other`)).toBeNull();
    expect(loadQuizDrafts('old')).toEqual({});
    expect(loadQuizDrafts('other')).toEqual({});
    expect(loadQuizDrafts('active')).toEqual(draft);
    expect(loadQuizProgress()?.session.sessionId).toBe('active');
    clearQuizProgress(['active']);
    expect(listQuizProgress()).toEqual([]);
    expect(localStorage.length).toBe(0);
  });

  it('损坏的练习不能切换为当前轮，不阻止其他轮继续或单独清理', () => {
    saveQuizProgress(quizProgress('broken', 1, [11], 0));
    saveQuizProgress(quizProgress('valid', 2, [21], 0));
    localStorage.setItem(`${LS_QUIZ_PROGRESS}.broken`, '{bad json');
    expect(loadQuizProgress({ bankId: 1 })).toBeNull();
    expect(activateQuizProgress('broken')).toBe(false);
    expect(loadQuizProgress()?.session.sessionId).toBe('valid');
    clearQuizProgress('broken');
    expect(listQuizProgress().map(item => item.sessionId)).toEqual(['valid']);
  });

  it('旧版背诵快照仅恢复最后一次已知评分，另存新进度和删除时互不覆盖', () => {
    const curveQueue = buildCurveQueue([5], 3);
    const old = {
      bankId: 2, sessionIds: [5], curveQueue, curveLoops: 3, version: 1,
      curveConfig: DEFAULT_SESSION_CURVE_CONFIG, index: 2, savedAt: 22,
      curveStates: { 5: { lastRatedEntryId: curveQueue[1].entryId } },
      submittedRatings: [[5, false]]
    };
    for (const key of [LS_STUDY_PROGRESS, LS_KNOWLEDGE_PROGRESS]) localStorage.setItem(key, JSON.stringify(old));
    const study = loadStudyProgress()!;
    const knowledge = loadKnowledgeMemorizeProgress()!;
    expect(study.entryRatings).toEqual({ [curveQueue[1].entryId]: false });
    expect(knowledge.entryRatings).toEqual(study.entryRatings);
    expect(knowledge.sessionId).not.toBe(study.sessionId);
    saveStudyProgress({ ...study, sessionId: 'questions:new', index: 0 });
    expect(loadStudyProgress(study.sessionId)?.index).toBe(2);
    clearStudyProgress(study.sessionId);
    expect(loadStudyProgress()?.index).toBe(0);
    expect(loadKnowledgeMemorizeProgress()?.index).toBe(2);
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
