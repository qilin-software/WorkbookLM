import { create } from 'zustand';
import { discardPracticeProgress, listPracticeProgress, type QuizProgressEntry } from '../lib/practiceProgress';

interface SessionState {
  sessionId?: string;
  paused: QuizProgressEntry[];
  submitting: ReadonlySet<string>;
  setSessionId: (sessionId?: string) => void;
  setSubmitting: (sessionId: string, value: boolean) => void;
  discard: (sessionIds: readonly string[]) => void;
}

const pausedSessions = (active?: string) => listPracticeProgress().filter(item => item.sessionId !== active);

export const useSessionStore = create<SessionState>((set, get) => ({
  sessionId: undefined,
  paused: pausedSessions(),
  submitting: new Set(),
  setSessionId: (sessionId) => set({ sessionId, paused: pausedSessions(sessionId) }),
  setSubmitting: (id, value) => set(state => {
    const submitting = new Set(state.submitting);
    if (value) submitting.add(id);
    else submitting.delete(id);
    // 仅后台判分结束时刷新卡片上的题号和总数，前台逐题提交无需刷新顶栏。
    return !value && id !== state.sessionId ? { submitting, paused: pausedSessions(state.sessionId) } : { submitting };
  }),
  discard: (sessionIds) => {
    // 确认框打开后，练习可能已恢复或开始判分，删除前再按当前状态筛一次。
    const { sessionId, submitting } = get();
    const ids = sessionIds.filter(id => id !== sessionId && !submitting.has(id));
    if (!ids.length) return;
    discardPracticeProgress(ids);
    set({ paused: pausedSessions(sessionId) });
  }
}));
