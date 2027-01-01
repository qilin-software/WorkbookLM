import type { CurveEntry, CurveItemState, SessionCurveConfig } from './sessionCurve';
import { readSessionCurveConfig } from './sessionCurve';
import type { QuizSession, SubmitResult } from './types';

export const LS_QUIZ_PROGRESS = 'drill.quiz.progress.v1';
const LS_QUIZ_INDEX = 'drill.quiz.sessions.v1';
export const LS_STUDY_PROGRESS = 'drill.study.progress.v1';
export const LS_KNOWLEDGE_PROGRESS = 'drill.knowledge.progress.v1';

export interface AnswerDraft {
  selected: string[];
  textAnswer: string;
}

export interface AnsweredQuestionState extends AnswerDraft {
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

export interface QuizProgressEntry {
  sessionId: string;
  bankId: number;
  index: number;
  total: number;
  savedAt: number;
}

interface QuizProgressIndex {
  activeSessionId?: string;
  legacySessionId?: string;
  entries: QuizProgressEntry[];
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

function writeJson(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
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

function parseQuizProgress(parsed: unknown): QuizProgressSnapshot | null {
  if (!isObject(parsed) || parsed.version !== 1) return null;
  const session = parsed.session;
  if (!isObject(session) || !Array.isArray(session.questions) || !session.questions.length) return null;
  const sessionId = session.sessionId;
  if (!(typeof sessionId === 'string' && sessionId.length > 0) && typeof sessionId !== 'number') return null;
  if (!isCurveQueue(parsed.curveQueue)) return null;
  // 旧版从 A 跳往 B 时可能把 B 的选择写进 A 的快照。题目本身记录的题库才是本轮所属题库。
  const bankId = session.questions[0]?.bankId ?? parsed.bankId;
  if (!Number.isSafeInteger(bankId) || !session.questions.every(q =>
    isObject(q) && Number.isSafeInteger(q.id) && (q.bankId == null || q.bankId === bankId)
    && typeof q.stem === 'string' && Array.isArray(q.options))) return null;
  const validQuestionIds = new Set<number>(session.questions.map(q => q.id));
  if (validQuestionIds.size !== session.questions.length) return null;
  if (!parsed.curveQueue.every((entry) => validQuestionIds.has(entry.resourceId))) {
    return null;
  }
  const index = clampIndex(parsed.index, parsed.curveQueue.length);
  const answerStates = isObject(parsed.answerStates) ? parsed.answerStates : {};
  if (!Object.values(answerStates).every(value => isAnswerDraft(value) && isObject(value.result)
      && typeof value.result.correctAnswer === 'string')) return null;
  const curveStates = isObject(parsed.curveStates)
    ? (parsed.curveStates as Record<number, CurveItemState>)
    : {};
  return {
    version: 1,
    bankId,
    selectedQuestionIds: [...validQuestionIds],
    session: { sessionId: String(sessionId), questions: session.questions },
    curveQueue: parsed.curveQueue,
    curveStates,
    curveConfig: sanitizeCurveConfig(parsed.curveConfig),
    index,
    answerStates: answerStates as Record<string, AnsweredQuestionState>,
    savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now()
  };
}

function quizEntry(snapshot: QuizProgressSnapshot): QuizProgressEntry {
  return {
    sessionId: snapshot.session.sessionId,
    bankId: snapshot.session.questions[0].bankId ?? snapshot.bankId!,
    index: clampIndex(snapshot.index, snapshot.curveQueue.length),
    total: snapshot.curveQueue.length,
    savedAt: snapshot.savedAt
  };
}

// 每轮一份快照，切题时只更新本轮和小索引，避免反复读写所有题库的题面。
function quizKey(sessionId: string, index: QuizProgressIndex): string {
  // 沿用旧存档的原键直到这轮结束，大题库无需在升级时临时占用两份空间。
  return sessionId === index.legacySessionId ? LS_QUIZ_PROGRESS : `${LS_QUIZ_PROGRESS}.${sessionId}`;
}

function quizIndex(): QuizProgressIndex {
  const raw = readJson(LS_QUIZ_INDEX);
  if (isObject(raw) && Array.isArray(raw.entries)) {
    return {
      activeSessionId: typeof raw.activeSessionId === 'string' ? raw.activeSessionId : undefined,
      legacySessionId: typeof raw.legacySessionId === 'string' ? raw.legacySessionId : undefined,
      entries: raw.entries.filter((entry): entry is QuizProgressEntry =>
        isObject(entry) && typeof entry.sessionId === 'string' && entry.sessionId.length > 0
        && Number.isSafeInteger(entry.bankId) && Number.isSafeInteger(entry.index)
        && Number.isSafeInteger(entry.total) && Number.isFinite(entry.savedAt))
    };
  }
  // 兼容只有一份进度的旧版。先打开另一题库时也把旧练习编入索引。
  const legacy = parseQuizProgress(readJson(LS_QUIZ_PROGRESS));
  if (!legacy) return { entries: [] };
  const sessionId = legacy.session.sessionId;
  return { activeSessionId: sessionId, legacySessionId: sessionId, entries: [quizEntry(legacy)] };
}

export function listQuizProgress(): QuizProgressEntry[] {
  return quizIndex().entries;
}

export function activateQuizProgress(sessionId: string): boolean {
  if (!loadQuizProgress({ sessionId })) return false;
  return writeJson(LS_QUIZ_INDEX, { ...quizIndex(), activeSessionId: sessionId });
}

export function loadQuizProgress(target: { bankId?: number; sessionId?: string; questionIds?: number[] } = {}): QuizProgressSnapshot | null {
  const index = quizIndex();
  const sessionId = target.sessionId ?? (target.bankId == null ? index.activeSessionId : undefined);
  if (target.bankId == null && !sessionId) return null;
  for (const entry of index.entries) {
    if (target.bankId != null && entry.bankId !== target.bankId) continue;
    if (sessionId && entry.sessionId !== sessionId) continue;
    const snapshot = parseQuizProgress(readJson(quizKey(entry.sessionId, index)));
    if (!snapshot || snapshot.session.sessionId !== entry.sessionId || snapshot.bankId !== entry.bankId) continue;
    const ids = target.questionIds;
    if (ids?.length && (ids.length !== snapshot.selectedQuestionIds.length
      || ids.some((id, i) => id !== snapshot.selectedQuestionIds[i]))) continue;
    return snapshot;
  }
  return null;
}

export function saveQuizProgress(snapshot: Omit<QuizProgressSnapshot, 'version' | 'savedAt'>, mode: 'active' | 'background' | 'paused' = 'active'): boolean {
  if (!snapshot.session?.questions?.length || !snapshot.curveQueue.length) return false;
  const current = { ...snapshot, version: 1 as const, savedAt: Date.now() };
  const entry = quizEntry(current);
  const { sessionId } = entry;
  const index = quizIndex();
  const background = mode === 'background';
  const existing = index.entries.some(item => item.sessionId === sessionId);
  // 判分期间换到了别的练习，不抢回焦点，也不恢复已由用户结束的练习。
  if (background && !existing) return false;
  const next = {
    ...index,
    // 主动返回选题时，只在后台保留这轮。刷新不能又把它拉回前台。
    activeSessionId: background ? index.activeSessionId : mode === 'paused' ? undefined : sessionId,
    entries: background
      ? index.entries.map(item => item.sessionId === sessionId ? entry : item)
      : [entry, ...index.entries.filter(item => item.sessionId !== sessionId)]
  };
  const key = quizKey(sessionId, index);
  if (!writeJson(key, current)) return false;
  if (!writeJson(LS_QUIZ_INDEX, next)) {
    if (!existing) removeKey(key);
    return false;
  }
  return true;
}

function isAnswerDraft(value: unknown): value is AnswerDraft & Record<string, unknown> {
  return isObject(value) && typeof value.textAnswer === 'string'
    && Array.isArray(value.selected) && value.selected.every(item => typeof item === 'string');
}

// 输入时只写选项与文本。题面、判分结果不随每个按键重写，主密码不进草稿。
function draftKey(sessionId: string): string {
  return `drill.quiz.drafts.v1.${sessionId}`;
}

export function loadQuizDrafts(sessionId: string): Record<string, AnswerDraft> {
  const drafts = readJson(draftKey(sessionId));
  if (!isObject(drafts)) return {};
  return Object.fromEntries(Object.entries(drafts).filter(([, draft]) => isAnswerDraft(draft))) as Record<string, AnswerDraft>;
}

export function saveQuizDrafts(sessionId: string, drafts: Record<string, AnswerDraft>): boolean {
  if (Object.keys(drafts).length) return writeJson(draftKey(sessionId), drafts);
  removeKey(draftKey(sessionId));
  return true;
}

/** 指定轮次时只清这些快照和草稿。仅无参数调用清空全部刷题进度。 */
export function clearQuizProgress(target?: string | readonly string[]): void {
  if (target !== undefined && !target.length) return;
  const index = quizIndex();
  const ids = new Set(typeof target === 'string' ? [target] : target ?? index.entries.map(entry => entry.sessionId));
  for (const id of ids) {
    removeKey(quizKey(id, index));
    removeKey(draftKey(id));
  }
  if (target === undefined) removeKey(LS_QUIZ_PROGRESS);
  const entries = index.entries.filter(item => !ids.has(item.sessionId));
  if (!entries.length) removeKey(LS_QUIZ_INDEX);
  else writeJson(LS_QUIZ_INDEX, {
    activeSessionId: index.activeSessionId && ids.has(index.activeSessionId) ? undefined : index.activeSessionId,
    legacySessionId: index.legacySessionId && ids.has(index.legacySessionId) ? undefined : index.legacySessionId,
    entries
  });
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
