import type { CurveEntry, CurveItemState, SessionCurveConfig } from './sessionCurve';
import { readSessionCurveConfig } from './sessionCurve';
import type { QuizSession, SubmitResult } from './types';

export const LS_QUIZ_PROGRESS = 'drill.quiz.progress.v1';
export const LS_STUDY_PROGRESS = 'drill.study.progress.v1';
export const LS_KNOWLEDGE_PROGRESS = 'drill.knowledge.progress.v1';

export interface AnsweredQuestionState {
  selected: string[];
  textAnswer: string;
  result: SubmitResult;
}

export interface QuizProgressSnapshot {
  version: 1;
  bankId?: number;
  selectedQuestionIds: number[];
  session: QuizSession;
  curveQueue: CurveEntry[];
  curveStates: Record<number, CurveItemState>;
  curveConfig: SessionCurveConfig;
  index: number;
  answerStates: Record<string, AnsweredQuestionState>;
  savedAt: number;
}

export interface StudyProgressSnapshot {
  version: 1;
  bankId?: number;
  sessionIds: number[];
  curveQueue: CurveEntry[];
  curveStates: Record<number, CurveItemState>;
  curveLoops: number;
  curveConfig: SessionCurveConfig;
  index: number;
  remembered: number[];
  reviewAgain: number[];
  submittedRatings: Array<[number, boolean]>;
  savedAt: number;
}

export interface KnowledgeMemorizeProgressSnapshot {
  version: 1;
  bankId?: number;
  sessionIds: number[];
  curveQueue: CurveEntry[];
  curveStates: Record<number, CurveItemState>;
  curveLoops: number;
  curveConfig: SessionCurveConfig;
  index: number;
  submittedRatings: Array<[number, boolean]>;
  savedAt: number;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isCurveQueue(value: unknown): value is CurveEntry[] {
  if (!Array.isArray(value) || value.length === 0) return false;
  return value.every(
    (entry) =>
      isObject(entry)
      && typeof entry.entryId === 'string'
      && typeof entry.resourceId === 'number'
      && Number.isFinite(entry.resourceId)
      && typeof entry.attempt === 'number'
      && typeof entry.round === 'number'
  );
}

function sanitizeCurveConfig(value: unknown): SessionCurveConfig {
  const fallback = readSessionCurveConfig();
  if (!isObject(value)) return fallback;
  return {
    enabled: typeof value.enabled === 'boolean' ? value.enabled : fallback.enabled,
    loops: typeof value.loops === 'number' && Number.isFinite(value.loops) ? value.loops : fallback.loops,
    strategy: value.strategy === 'group' || value.strategy === 'tail' || value.strategy === 'gap'
      ? value.strategy
      : fallback.strategy,
    groupSize: typeof value.groupSize === 'number' && Number.isFinite(value.groupSize) ? value.groupSize : fallback.groupSize,
    gap: typeof value.gap === 'number' && Number.isFinite(value.gap) ? value.gap : fallback.gap,
    maxRepeats: typeof value.maxRepeats === 'number' && Number.isFinite(value.maxRepeats) ? value.maxRepeats : fallback.maxRepeats,
    passStreak: typeof value.passStreak === 'number' && Number.isFinite(value.passStreak) ? value.passStreak : fallback.passStreak,
    skipPassed: typeof value.skipPassed === 'boolean' ? value.skipPassed : fallback.skipPassed,
    nextRoundOrder: value.nextRoundOrder === 'original' || value.nextRoundOrder === 'wrongFirst' || value.nextRoundOrder === 'random'
      ? value.nextRoundOrder
      : fallback.nextRoundOrder
  };
}

function clampIndex(value: unknown, length: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(Math.floor(value), Math.max(0, length - 1)));
}

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 忽略隐私模式或配额不足时的存储异常，不影响练习交互
  }
}

function removeKey(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

function sanitizeRatings(value: unknown): Array<[number, boolean]> {
  if (!Array.isArray(value)) return [];
  const out: Array<[number, boolean]> = [];
  for (const pair of value) {
    if (Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'number' && typeof pair[1] === 'boolean') {
      out.push([pair[0], pair[1]]);
    }
  }
  return out;
}

function sanitizeNumberArray(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is number => typeof item === 'number' && Number.isFinite(item));
}

export function loadQuizProgress(): QuizProgressSnapshot | null {
  const parsed = readJson(LS_QUIZ_PROGRESS);
  if (!isObject(parsed) || parsed.version !== 1) return null;
  const session = parsed.session;
  const hasSessionId =
    (typeof session === 'object' && session !== null && 'sessionId' in session)
    && ((typeof (session as { sessionId: unknown }).sessionId === 'string' && (session as { sessionId: string }).sessionId.length > 0)
      || typeof (session as { sessionId: unknown }).sessionId === 'number');
  if (!isObject(session) || !hasSessionId || !Array.isArray(session.questions) || session.questions.length === 0) {
    return null;
  }
  if (!isCurveQueue(parsed.curveQueue)) return null;
  const validQuestionIds = new Set(
    (session.questions as Array<{ id?: unknown }>)
      .map((q) => q?.id)
      .filter((id): id is number => typeof id === 'number')
  );
  if (!parsed.curveQueue.every((entry) => validQuestionIds.has(entry.resourceId))) {
    return null;
  }
  const index = clampIndex(parsed.index, parsed.curveQueue.length);
  const answerStates = isObject(parsed.answerStates)
    ? (parsed.answerStates as Record<string, AnsweredQuestionState>)
    : {};
  const curveStates = isObject(parsed.curveStates)
    ? (parsed.curveStates as Record<number, CurveItemState>)
    : {};
  return {
    version: 1,
    bankId: typeof parsed.bankId === 'number' && Number.isFinite(parsed.bankId) ? parsed.bankId : undefined,
    selectedQuestionIds: sanitizeNumberArray(parsed.selectedQuestionIds),
    session: session as unknown as QuizSession,
    curveQueue: parsed.curveQueue,
    curveStates,
    curveConfig: sanitizeCurveConfig(parsed.curveConfig),
    index,
    answerStates,
    savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now()
  };
}

export function saveQuizProgress(snapshot: Omit<QuizProgressSnapshot, 'version' | 'savedAt'>): void {
  if (!snapshot.session?.questions?.length || !snapshot.curveQueue.length) return;
  writeJson(LS_QUIZ_PROGRESS, {
    ...snapshot,
    version: 1 as const,
    savedAt: Date.now()
  });
}

export function clearQuizProgress(): void {
  removeKey(LS_QUIZ_PROGRESS);
}

export function loadStudyProgress(): StudyProgressSnapshot | null {
  const parsed = readJson(LS_STUDY_PROGRESS);
  if (!isObject(parsed) || parsed.version !== 1) return null;
  const sessionIds = sanitizeNumberArray(parsed.sessionIds);
  if (!sessionIds.length || !isCurveQueue(parsed.curveQueue)) return null;
  return {
    version: 1,
    bankId: typeof parsed.bankId === 'number' && Number.isFinite(parsed.bankId) ? parsed.bankId : undefined,
    sessionIds,
    curveQueue: parsed.curveQueue,
    curveStates: isObject(parsed.curveStates) ? (parsed.curveStates as Record<number, CurveItemState>) : {},
    curveLoops: typeof parsed.curveLoops === 'number' && parsed.curveLoops >= 1 ? Math.floor(parsed.curveLoops) : 1,
    curveConfig: sanitizeCurveConfig(parsed.curveConfig),
    index: clampIndex(parsed.index, parsed.curveQueue.length),
    remembered: sanitizeNumberArray(parsed.remembered),
    reviewAgain: sanitizeNumberArray(parsed.reviewAgain),
    submittedRatings: sanitizeRatings(parsed.submittedRatings),
    savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now()
  };
}

export function saveStudyProgress(snapshot: Omit<StudyProgressSnapshot, 'version' | 'savedAt'>): void {
  if (!snapshot.sessionIds.length || !snapshot.curveQueue.length) return;
  writeJson(LS_STUDY_PROGRESS, {
    ...snapshot,
    version: 1 as const,
    savedAt: Date.now()
  });
}

export function clearStudyProgress(): void {
  removeKey(LS_STUDY_PROGRESS);
}

export function loadKnowledgeMemorizeProgress(): KnowledgeMemorizeProgressSnapshot | null {
  const parsed = readJson(LS_KNOWLEDGE_PROGRESS);
  if (!isObject(parsed) || parsed.version !== 1) return null;
  const sessionIds = sanitizeNumberArray(parsed.sessionIds);
  if (!sessionIds.length || !isCurveQueue(parsed.curveQueue)) return null;
  return {
    version: 1,
    bankId: typeof parsed.bankId === 'number' && Number.isFinite(parsed.bankId) ? parsed.bankId : undefined,
    sessionIds,
    curveQueue: parsed.curveQueue,
    curveStates: isObject(parsed.curveStates) ? (parsed.curveStates as Record<number, CurveItemState>) : {},
    curveLoops: typeof parsed.curveLoops === 'number' && parsed.curveLoops >= 1 ? Math.floor(parsed.curveLoops) : 1,
    curveConfig: sanitizeCurveConfig(parsed.curveConfig),
    index: clampIndex(parsed.index, parsed.curveQueue.length),
    submittedRatings: sanitizeRatings(parsed.submittedRatings),
    savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now()
  };
}

export function saveKnowledgeMemorizeProgress(
  snapshot: Omit<KnowledgeMemorizeProgressSnapshot, 'version' | 'savedAt'>
): void {
  if (!snapshot.sessionIds.length || !snapshot.curveQueue.length) return;
  writeJson(LS_KNOWLEDGE_PROGRESS, {
    ...snapshot,
    version: 1 as const,
    savedAt: Date.now()
  });
}

export function clearKnowledgeMemorizeProgress(): void {
  removeKey(LS_KNOWLEDGE_PROGRESS);
}

export function clearAllPracticeProgress(): void {
  clearQuizProgress();
  clearStudyProgress();
  clearKnowledgeMemorizeProgress();
}
