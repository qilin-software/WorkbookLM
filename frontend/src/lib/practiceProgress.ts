import type { CurveEntry, CurveItemState, SessionCurveConfig } from './sessionCurve';
import { DEFAULT_QUIZ_CURVE_CONFIG, normalizeSessionCurveConfig, readSessionCurveConfig } from './sessionCurve';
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

export type MemorizeKind = 'questions' | 'knowledge';

export interface QuizProgressEntry {
  kind?: MemorizeKind;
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

export interface MemorizeProgressSnapshot {
  sessionId: string;
  entryRatings: Record<string, boolean>;
  revealed: boolean;
  selectedOption: string | null;
  remembered?: number[];
  reviewAgain?: number[];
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

function sanitizeCurveConfig(value: unknown, defaults = readSessionCurveConfig()): SessionCurveConfig {
  return normalizeSessionCurveConfig(isObject(value) ? value : undefined, defaults);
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
    // 缺少配置的旧版刷题进度始终按原来的单轮恢复，避免套用后来保存的新偏好。
    curveConfig: sanitizeCurveConfig(parsed.curveConfig, DEFAULT_QUIZ_CURVE_CONFIG),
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

function parseMemorizeProgress(parsed: unknown, kind: MemorizeKind): MemorizeProgressSnapshot | null {
  if (!isObject(parsed) || parsed.version !== 1) return null;
  const sessionIds = sanitizeNumberArray(parsed.sessionIds);
  if (!sessionIds.length || !isCurveQueue(parsed.curveQueue)) return null;
  const curveStates = isObject(parsed.curveStates) ? parsed.curveStates as Record<number, CurveItemState> : {};
  const submittedRatings = sanitizeRatings(parsed.submittedRatings);
  const entryRatings: Record<string, boolean> = {};
  // 旧版只记录每项最后一次评分，不能把其他轮的同一项也标为已评。
  if (isObject(parsed.entryRatings)) {
    for (const [key, value] of Object.entries(parsed.entryRatings)) {
      if (typeof value === 'boolean') entryRatings[key] = value;
    }
  } else {
    for (const [id, known] of submittedRatings) {
      const last = curveStates[id]?.lastRatedEntryId;
      if (last) entryRatings[last] = known;
    }
  }
  return {
    sessionId: typeof parsed.sessionId === 'string' && parsed.sessionId ? parsed.sessionId : `${kind}:legacy`,
    entryRatings,
    revealed: parsed.revealed === true,
    selectedOption: typeof parsed.selectedOption === 'string' ? parsed.selectedOption : null,
    version: 1,
    bankId: typeof parsed.bankId === 'number' && Number.isFinite(parsed.bankId) ? parsed.bankId : undefined,
    sessionIds,
    curveQueue: parsed.curveQueue,
    curveStates,
    curveLoops: typeof parsed.curveLoops === 'number' && parsed.curveLoops >= 1 ? Math.floor(parsed.curveLoops) : 1,
    curveConfig: sanitizeCurveConfig(parsed.curveConfig),
    index: clampIndex(parsed.index, parsed.curveQueue.length),
    remembered: sanitizeNumberArray(parsed.remembered),
    reviewAgain: sanitizeNumberArray(parsed.reviewAgain),
    submittedRatings,
    savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now()
  };
}

function createProgressStore<T>(
  baseKey: string, indexKey: string,
  parse: (value: unknown) => T | null, describe: (value: T) => QuizProgressEntry
) {
  // 每轮一份快照，切题时只更新本轮和小索引，避免反复读写所有题库的题面。
  function key(sessionId: string, index: QuizProgressIndex): string {
    // 沿用旧存档的原键直到这轮结束，大题库无需在升级时临时占用两份空间。
    return sessionId === index.legacySessionId ? baseKey : `${baseKey}.${sessionId}`;
  }

  function readIndex(): QuizProgressIndex {
    const raw = readJson(indexKey);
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
    const legacy = parse(readJson(baseKey));
    if (!legacy) return { entries: [] };
    const entry = describe(legacy);
    const { sessionId } = entry;
    return { activeSessionId: sessionId, legacySessionId: sessionId, entries: [entry] };
  }

  function load(sessionId?: string): T | null {
    const index = readIndex();
    const id = sessionId ?? index.activeSessionId;
    if (!id || !index.entries.some(entry => entry.sessionId === id)) return null;
    const snapshot = parse(readJson(key(id, index)));
    return snapshot && describe(snapshot).sessionId === id ? snapshot : null;
  }

  function activate(sessionId: string): boolean {
    if (!load(sessionId)) return false;
    return writeJson(indexKey, { ...readIndex(), activeSessionId: sessionId });
  }

  function save(current: T, mode: 'active' | 'paused' | 'background'): boolean {
    const entry = describe(current);
    const { sessionId } = entry;
    const index = readIndex();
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
    const storageKey = key(sessionId, index);
    if (!writeJson(storageKey, current)) return false;
    if (!writeJson(indexKey, next)) {
      if (!existing) removeKey(storageKey);
      return false;
    }
    return true;
  }

  /** 指定轮次时只清这些快照和草稿。仅无参数调用清空该模式的全部进度。 */
  function clear(target?: string | readonly string[]): void {
    if (target !== undefined && !target.length) return;
    const index = readIndex();
    const ids = new Set(typeof target === 'string' ? [target] : target ?? index.entries.map(entry => entry.sessionId));
    for (const id of ids) {
      removeKey(key(id, index));
      if (baseKey === LS_QUIZ_PROGRESS) removeKey(draftKey(id));
    }
    if (target === undefined) removeKey(baseKey);
    const entries = index.entries.filter(item => !ids.has(item.sessionId));
    if (!entries.length) removeKey(indexKey);
    else writeJson(indexKey, {
      activeSessionId: index.activeSessionId && ids.has(index.activeSessionId) ? undefined : index.activeSessionId,
      legacySessionId: index.legacySessionId && ids.has(index.legacySessionId) ? undefined : index.legacySessionId,
      entries
    });
  }

  return { readIndex, key, load, activate, save, clear };
}

const quizzes = createProgressStore(LS_QUIZ_PROGRESS, LS_QUIZ_INDEX, parseQuizProgress, quizEntry);
export const clearQuizProgress = quizzes.clear;

export function listQuizProgress(): QuizProgressEntry[] {
  return quizzes.readIndex().entries;
}

export function activateQuizProgress(sessionId: string): boolean {
  if (!loadQuizProgress({ sessionId })) return false;
  return writeJson(LS_QUIZ_INDEX, { ...quizzes.readIndex(), activeSessionId: sessionId });
}

export function loadQuizProgress(target: { bankId?: number; sessionId?: string; questionIds?: number[] } = {}): QuizProgressSnapshot | null {
  const index = quizzes.readIndex();
  const sessionId = target.sessionId ?? (target.bankId == null ? index.activeSessionId : undefined);
  if (target.bankId == null && !sessionId) return null;
  for (const entry of index.entries) {
    if (target.bankId != null && entry.bankId !== target.bankId) continue;
    if (sessionId && entry.sessionId !== sessionId) continue;
    const snapshot = parseQuizProgress(readJson(quizzes.key(entry.sessionId, index)));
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
  return quizzes.save(current, mode);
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

function memorizeStore(kind: MemorizeKind, baseKey: string) {
  const store = createProgressStore<MemorizeProgressSnapshot>(
    baseKey, `${baseKey}.sessions`, raw => parseMemorizeProgress(raw, kind),
    snapshot => ({
      kind, sessionId: snapshot.sessionId, bankId: snapshot.bankId ?? 0,
      index: clampIndex(snapshot.index, snapshot.curveQueue.length),
      total: snapshot.curveQueue.length, savedAt: snapshot.savedAt
    })
  );
  function save(
    value: Omit<MemorizeProgressSnapshot, 'version' | 'savedAt' | 'sessionId' | 'entryRatings' | 'revealed' | 'selectedOption'>
      & Partial<Pick<MemorizeProgressSnapshot, 'sessionId' | 'entryRatings' | 'revealed' | 'selectedOption'>>,
    mode: 'active' | 'paused' = 'active'
  ) {
    if (!value.sessionIds.length || !value.curveQueue.length) return false;
    return store.save({
      entryRatings: {}, revealed: false, selectedOption: null, ...value,
      sessionId: value.sessionId ?? `${kind}:legacy`, version: 1, savedAt: Date.now()
    }, mode);
  }
  return { ...store, save };
}

export const memorizeProgress = {
  questions: memorizeStore('questions', LS_STUDY_PROGRESS),
  knowledge: memorizeStore('knowledge', LS_KNOWLEDGE_PROGRESS)
};
export const { load: loadStudyProgress, save: saveStudyProgress, clear: clearStudyProgress } = memorizeProgress.questions;
export const {
  load: loadKnowledgeMemorizeProgress, save: saveKnowledgeMemorizeProgress, clear: clearKnowledgeMemorizeProgress
} = memorizeProgress.knowledge;

export function listPracticeProgress(): QuizProgressEntry[] {
  return [...listQuizProgress(), ...memorizeProgress.questions.readIndex().entries, ...memorizeProgress.knowledge.readIndex().entries]
    .sort((a, b) => b.savedAt - a.savedAt);
}

export function discardPracticeProgress(ids: readonly string[]): void {
  const targets = new Set(ids);
  for (const store of [quizzes, memorizeProgress.questions, memorizeProgress.knowledge]) {
    store.clear(store.readIndex().entries.map(entry => entry.sessionId).filter(id => targets.has(id)));
  }
}

export function clearAllPracticeProgress(): void {
  clearQuizProgress();
  clearStudyProgress();
  clearKnowledgeMemorizeProgress();
}
