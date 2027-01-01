import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Empty, Input, Message, Modal, Select, Space, Spin, Tag, Typography } from '@arco-design/web-react';
import { CalendarPlus, Check, CheckCircle2, ChevronLeft, ChevronRight, FilePlus2, Play, RotateCcw, Sparkles, X } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { get, post, put } from '../lib/api';
import { friendlyMessage } from '../lib/errors';
import type { Bank, NotePage, Notebook, Question, QuizSession, SubmitResult } from '../lib/types';
import { useSessionStore } from '../stores/sessionStore';
import { useUiStore } from '../stores/uiStore';
import { MarkdownContent } from '../components/markdown/MarkdownRenderer';
import { questionsToMarkdown } from '../lib/aiContext';
import { useRegisterPageContext } from '../hooks/useRegisterPageContext';
import { AdvancedQuestionSelector } from '../components/AdvancedQuestionSelector';
import { QuestionNumberJumpDialog } from '../components/QuestionNumberJumpDialog';
import { displayAnswer, questionTypeColor, questionTypeLabel } from '../lib/quiz';
import { AddToPlanModal } from '../components/AddToPlanModal';
import { CompletePlanButton } from '../components/CompletePlanButton';
import { DayQueueSessionBar, finishDayQueueStep } from '../components/DayQueueSessionBar';
import { SessionPlanRecommendModal } from '../components/SessionPlanRecommendModal';
import { planScopeFromSearch } from '../lib/planProgress';
import { completeStudy } from '../lib/study';
import { truncateTitle } from '../lib/studyPlan';
import { applyCurveAnswer, buildCurveQueue, readSessionCurveConfig } from '../lib/sessionCurve';
import type { CurveEntry, CurveItemState } from '../lib/sessionCurve';
import { usePersistSlice } from '../hooks/useViewState';
import { captureIdSet, putScoped, readIdSet, readPageSlice } from '../lib/viewState';
import { describeAccelerator, describeAccelerators, resolveShortcutAction } from '../lib/shortcuts';
import { gridDirection, gridHints, gridNeighborIndex, optionActions } from '../lib/questionNavigation';
import { clearQuizProgress, loadQuizProgress, saveQuizProgress, type AnsweredQuestionState } from '../lib/practiceProgress';

const { Text } = Typography;

function AddToNoteModal({ question, visible, onClose }: { question?: Question; visible: boolean; onClose: () => void }): JSX.Element {
  const [notebookId, setNotebookId] = useState<number>();
  const [pageId, setPageId] = useState<number>();
  const notebooksQuery = useQuery({ queryKey: ['notebooks'], queryFn: () => get<Notebook[]>('/api/notebooks'), enabled: visible });
  const pagesQuery = useQuery({ queryKey: ['note-pages', notebookId], queryFn: () => get<NotePage[]>(`/api/notebooks/${notebookId}/pages`), enabled: visible && notebookId !== undefined });

  useEffect(() => {
    if (notebookId === undefined && notebooksQuery.data?.length) setNotebookId(notebooksQuery.data[0].id);
  }, [notebookId, notebooksQuery.data]);
  useEffect(() => {
    if (pageId === undefined && pagesQuery.data?.length) setPageId(pagesQuery.data[0].id);
  }, [pageId, pagesQuery.data]);

  const add = async (): Promise<void> => {
    if (!question || !pageId) return;
    try {
      await post(`/api/notes/pages/${pageId}/questions/${question.id}`, {});
      Message.success('题目已添加到笔记');
      onClose();
    } catch (error) {
      Message.error(friendlyMessage(error, '添加失败，请稍后重试'));
    }
  };

  return <Modal title="添加到笔记" visible={visible} onCancel={onClose} onOk={() => void add()} okText="添加" autoFocus={false}>
    {notebooksQuery.isLoading ? <Spin /> : notebooksQuery.data?.length ? <Space direction="vertical" style={{ width: '100%' }}>
      <Select placeholder="选择笔记本" value={notebookId} onChange={(value) => { setNotebookId(Number(value)); setPageId(undefined); }}>
        {notebooksQuery.data.map((notebook) => <Select.Option key={notebook.id} value={notebook.id}>{notebook.title}</Select.Option>)}
      </Select>
      <Select placeholder="选择页面" value={pageId} onChange={(value) => setPageId(Number(value))}>
        {pagesQuery.data?.map((page) => <Select.Option key={page.id} value={page.id}>{page.title}</Select.Option>)}
      </Select>
      {!pagesQuery.isLoading && !pagesQuery.data?.length && <Text type="secondary">该笔记本还没有页面，请先在笔记本页创建页面。</Text>}
    </Space> : <Empty description="还没有笔记本" />}
  </Modal>;
}

export function QuizPage({ contextActive = true }: { contextActive?: boolean } = {}): JSX.Element {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const { setSessionId } = useSessionStore();
  const setAiOpen = useUiStore((state) => state.setAiOpen);
  // 底部快捷键提示跟随「设置 → 常规 → 快捷键」里的当前绑定
  const shortcutConfig = useUiStore((state) => state.shortcutConfig);
  const [jumpDialogVisible, setJumpDialogVisible] = useState(false);
  const shortcutHint = useMemo(() => {
    const parts: string[] = [];
    if (shortcutConfig.quizSubmit.length) parts.push(`${describeAccelerators(shortcutConfig.quizSubmit, '/')} 提交`);
    const prevKeys = shortcutConfig.quizPrev;
    const nextKeys = shortcutConfig.quizNext.filter(key => !shortcutConfig.quizSubmit.includes(key));
    if (prevKeys.length) parts.push(`${describeAccelerators(prevKeys, '/')} 上一题`);
    if (nextKeys.length) parts.push(`${describeAccelerators(nextKeys, '/')} 下一题`);
    parts.push(...gridHints(shortcutConfig, 'quiz'));
    if (shortcutConfig.quizJump.length) parts.push(`${describeAccelerators(shortcutConfig.quizJump, '/')} 按题号跳转`);
    const ai = shortcutConfig.toggleAi[0];
    return `${parts.join('，')}${ai ? ` · ${describeAccelerator(ai)} AI` : ''}`;
  }, [shortcutConfig]);
  const banksQuery = useQuery({ queryKey: ['banks'], queryFn: () => get<Bank[]>('/api/banks') });
  const initialBank = Number(searchParams.get('bankId')) || undefined;
  const { planItemId, planDate } = planScopeFromSearch(searchParams);
  const questionIds = useMemo(() => searchParams.get('questionIds')?.split(',').map(Number).filter(Boolean), [searchParams]);
  /** 题库页携带已选题目跳转：展示选题器供继续调整，开始练习用调整后的清单 */
  const fromBank = searchParams.get('from') === 'bank';
  const autoStart = searchParams.get('autoStart') === '1';
  const dayQueueMode = searchParams.get('dayQueue') === '1';
  /** From calendar memory-curve queue: right/wrong drives SRS with forceAdvance. */
  const fromQueue = searchParams.get('fromQueue') === '1' || dayQueueMode;
  /** 日历/计划深链（今日队列「去学习」、计划组「去学习」）带来的 id 是排程而非用户勾选，不写入练习记忆。 */
  const fromPlanDeepLink = planItemId !== undefined || planDate !== undefined;
  const scheduleIdFromQuery = Number(searchParams.get('scheduleId')) || undefined;
  /** Single-resource deep link → CompletePlanButton can target that resource. */
  const planResourceId = questionIds?.length === 1 ? questionIds[0] : undefined;
  const allowProgressPersistence = !autoStart && !fromQueue && !fromPlanDeepLink && !questionIds?.length;
  const [initialProgress] = useState(() => (allowProgressPersistence ? loadQuizProgress() : null));
  const initialEntryAnswer = initialProgress
    ? initialProgress.answerStates[initialProgress.curveQueue[initialProgress.index]?.entryId]
    : undefined;
  const cachedPractice = readPageSlice('practice');
  const [bankId, setBankId] = useState<number | undefined>(initialBank ?? initialProgress?.bankId ?? cachedPractice.quizBankId);
  const questionsQuery = useQuery({ queryKey: ['quiz-questions', bankId], queryFn: () => get<Question[]>(`/api/banks/${bankId}/questions`), enabled: bankId !== undefined && (!questionIds?.length || fromBank) });
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<number[]>(
    questionIds ?? (initialProgress?.selectedQuestionIds.length ? initialProgress.selectedQuestionIds : [])
  );
  /** 已套用记忆勾选的题库；未套用前不写记忆，避免旧选择覆盖。必须是 state，否则套用同值时不会重渲染。 */
  const [selectionHydratedBank, setSelectionHydratedBank] = useState<number | undefined>(initialProgress?.bankId);
  const [session, setSession] = useState<QuizSession | undefined>(initialProgress?.session);
  const [index, setIndex] = useState(initialProgress?.index ?? 0);
  const [selected, setSelected] = useState<string[]>(initialEntryAnswer?.selected ?? []);
  const [textAnswer, setTextAnswer] = useState(initialEntryAnswer?.textAnswer ?? '');
  const [result, setResult] = useState<SubmitResult | undefined>(initialEntryAnswer?.result);
  const [submitting, setSubmitting] = useState(false);
  const [masterPassword, setMasterPassword] = useState('');
  const [noteQuestion, setNoteQuestion] = useState<Question>();
  const [noteVisible, setNoteVisible] = useState(false);
  /** 按队列条目 entryId 索引作答状态，错题重现时原槽位保留红色错题标记，新重现槽位以未作答状态开始。 */
  const [answerStates, setAnswerStates] = useState<Record<string, AnsweredQuestionState>>(initialProgress?.answerStates ?? {});
  const [planVisible, setPlanVisible] = useState(false);
  const [planItems, setPlanItems] = useState<Array<{ resourceId: number; title: string }>>([]);
  const [recommendVisible, setRecommendVisible] = useState(false);
  const [recommendPayload, setRecommendPayload] = useState<{
    wrongQuestionIds?: number[];
    answered?: Array<{ questionId: number; isCorrect: boolean | null }>;
  }>({});
  const recommendShownRef = useRef(false);
  const autoStartedRef = useRef(false);
  // 会话内记忆曲线：答错题延迟重现
  const [curveQueue, setCurveQueue] = useState<CurveEntry[]>(initialProgress?.curveQueue ?? []);
  const [curveStates, setCurveStates] = useState<Record<number, CurveItemState>>(initialProgress?.curveStates ?? {});
  const curveConfigRef = useRef(initialProgress?.curveConfig ?? readSessionCurveConfig());

  useEffect(() => {
    if (initialProgress?.session.sessionId) setSessionId(initialProgress.session.sessionId);
  }, [initialProgress, setSessionId]);

  useEffect(() => {
    if (!allowProgressPersistence || !session || !curveQueue.length) return;
    saveQuizProgress({
      bankId,
      selectedQuestionIds,
      session,
      curveQueue,
      curveStates,
      curveConfig: curveConfigRef.current,
      index,
      answerStates
    });
  }, [allowProgressPersistence, answerStates, bankId, curveQueue, curveStates, index, selectedQuestionIds, session]);

  useEffect(() => {
    if (!bankId && banksQuery.data?.length) setBankId(banksQuery.data[0].id);
  }, [bankId, banksQuery.data]);
  useEffect(() => {
    const banks = banksQuery.data;
    if (!banks?.length || bankId === undefined) return;
    if (!banks.some((bank) => bank.id === bankId)) setBankId(undefined);
  }, [bankId, banksQuery.data]);
  useEffect(() => {
    if (questionIds?.length) {
      setSelectionHydratedBank(bankId);
      setSelectedQuestionIds(questionIds);
    }
    else if (questionsQuery.data) {
      const available = questionsQuery.data.map((item) => item.id);
      const availableSet = new Set(available);
      setSelectionHydratedBank(bankId);
      // 恢复勾选只保留当前题库真实存在的题，清掉旧版本把计划/队列深链跨库误写进来的脏 id。
      const restored = readIdSet(cachedPractice.quizSelection, bankId, available);
      setSelectedQuestionIds(restored ? restored.filter((id) => availableSet.has(id)) : available);
    }
  }, [bankId, questionIds, questionsQuery.data, selectionHydratedBank]); // eslint-disable-line react-hooks/exhaustive-deps -- cachedPractice 每次渲染重读
  // 日历/今日队列/计划深链带来的 id 清单是「排程」而不是用户勾选，不写入记忆；
  // 本库勾选尚未套用前也不写，避免用切换前的旧勾选覆盖记忆。
  usePersistSlice('practice', autoStart || fromQueue || fromPlanDeepLink || selectionHydratedBank !== bankId ? {} : {
    quizBankId: bankId,
    quizSelection: putScoped(cachedPractice.quizSelection, bankId, captureIdSet(selectedQuestionIds, questionsQuery.data?.length ?? 0))
  });

  const questionBySessionId = useMemo(() => new Map((session?.questions ?? []).map((item) => [item.id, item])), [session?.questions]);
  const currentEntry = curveQueue[index];
  const question = currentEntry ? questionBySessionId.get(currentEntry.resourceId) : undefined;

  const pageContext = useMemo(() => {
    if (!question) {
      return { kind: 'quiz' as const, title: '刷题（未开始）', markdown: '', route: '/quiz' };
    }
    const body = questionsToMarkdown([{
      ...question,
      answer: result ? result.correctAnswer ?? question.answer : undefined,
      analysis: result ? result.analysis ?? question.analysis : undefined
    }]);
    return {
      kind: 'quiz' as const,
      title: `刷题 · 第 ${index + 1} 题`,
      markdown: body,
      route: '/quiz',
      questionId: question.id,
      bankId: question.bankId
    };
  }, [index, question, result]);

  useRegisterPageContext(pageContext, contextActive);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!contextActive || jumpDialogVisible || event.isComposing || !session) return;
      const target = event.target;
      if (target instanceof HTMLElement) {
        if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable) return;
        // 操作按钮聚焦时放行其原生 Enter/Space 点击，避免重复触发；但方向键、PgDn/PgUp、N/P、1-4 等快捷键仍应生效。
        if (target.tagName === 'BUTTON'
          && (event.key === 'Enter' || event.key === ' ')
          && !target.classList.contains('quiz-option')
          && !target.classList.contains('palette-item')) {
          return;
        }
      }
      if (!result && question) {
        const choice = resolveShortcutAction(event, shortcutConfig, optionActions);
        const position = optionActions.findIndex(id => id === choice);
        const value = question.type === 'true_false' ? ['true', 'false'][position] : question.options[position]?.key;
        if (value !== undefined) {
          event.preventDefault();
          choose(value);
          return;
        }
      }
      const direction = gridDirection(event, shortcutConfig, 'quiz');
      if (direction) {
        event.preventDefault();
        const nextIndex = gridNeighborIndex(index, direction, curveQueue.length, curveQueue);
        if (nextIndex !== null) jump(nextIndex);
        return;
      }
      // Enter 提交/下一题与可自定义的顺序导航；题号跳转独立于作答状态。
      const action = resolveShortcutAction(event, shortcutConfig, result
        ? ['quizNext', 'quizPrev', 'quizJump']
        : ['quizSubmit', 'quizNext', 'quizPrev', 'quizJump']);
      if (action === 'quizJump') {
        event.preventDefault();
        setJumpDialogVisible(true);
        return;
      }
      if (action === 'quizSubmit') {
        event.preventDefault();
        void submit();
        return;
      }
      if (action === 'quizNext') {
        if (index >= curveQueue.length - 1 && !result) return;
        event.preventDefault();
        next();
        return;
      }
      if (action === 'quizPrev') {
        event.preventDefault();
        previous();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const start = async (): Promise<void> => {
    if (!bankId && !questionIds?.length) {
      Message.warning('请先选择题库');
      return;
    }
    try {
      const plannedIds = questionIds?.length && !fromBank ? questionIds : selectedQuestionIds;
      if (!plannedIds.length) { Message.warning('请至少选择一道题'); return; }
      const newSession = await post<QuizSession>('/api/quiz/sessions', { bankId, questionIds: plannedIds, shuffle: false, limit: plannedIds.length });
      setSession(newSession);
      setSessionId(newSession.sessionId);
      // 刷题保持原行为：单轮 + 错题延迟重现；多轮循环与组末复习仅用于背诵模式
      curveConfigRef.current = { ...readSessionCurveConfig(), loops: 1, strategy: 'gap', nextRoundOrder: 'original' };
      setCurveQueue(buildCurveQueue(newSession.questions.map((item) => item.id)));
      setCurveStates({});
      setIndex(0);
      setSelected([]);
      setTextAnswer('');
      setResult(undefined);
      setAnswerStates({});
      setMasterPassword('');
      recommendShownRef.current = false;
      setRecommendVisible(false);
    } catch (error) {
      Message.error(friendlyMessage(error, '无法开始练习，请稍后重试'));
    }
  };

  /** 结束当前会话，回到练习初始（选题）界面。会话结束弹窗关闭与「重新选择」共用。 */
  const resetToSetup = (): void => {
    if (allowProgressPersistence) clearQuizProgress();
    setSession(undefined);
    setResult(undefined);
    setMasterPassword('');
    setAnswerStates({});
    setCurveQueue([]);
    setCurveStates({});
    setIndex(0);
    setSelected([]);
    setTextAnswer('');
    recommendShownRef.current = false;
    setRecommendVisible(false);
  };

  // Day-queue / deep-link: auto start once when questionIds present.
  useEffect(() => {
    if (!autoStart || !questionIds?.length || autoStartedRef.current || session) return;
    autoStartedRef.current = true;
    void start();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- start once per deep link
  }, [autoStart, questionIds, session]);

  const choose = (key: string): void => {
    if (!question || result) return;
    setSelected((current) => question.type === 'multiple' ? current.includes(key) ? current.filter((value) => value !== key) : [...current, key].sort() : [key]);
  };

  const submit = async (): Promise<void> => {
    if (submitting || result) return;
    const userAnswer = question && (question.type === 'single' || question.type === 'multiple' || question.type === 'true_false') ? selected.join(',') : textAnswer.trim();
    if (!session || !question || !currentEntry || !userAnswer) {
      Message.warning('请填写或选择答案');
      return;
    }
    const entryId = currentEntry.entryId;
    setSubmitting(true);
    try {
      const submission = await post<SubmitResult>(`/api/quiz/sessions/${session.sessionId}/submit`, { questionId: question.id, userAnswer, timeSpent: 0, useAiGrading: question.type === 'essay', masterPassword: question.type === 'essay' && masterPassword ? masterPassword : undefined });
      setResult(submission);
      setAnswerStates((states) => ({ ...states, [entryId]: { selected: [...selected], textAnswer, result: submission } }));
      // 会话内记忆曲线：答错延迟重现；新重现条目使用独立 entryId，不清除当前槽位的错题记录与红色标记。
      if (submission.isCorrect != null || question.type === 'essay') {
        const curve = applyCurveAnswer(curveQueue, index, submission.isCorrect ?? true, curveStates, curveConfigRef.current);
        setCurveQueue(curve.entries);
        setCurveStates(curve.states);
      }
      // Right/wrong → mastery for memory curve when enrolled.
      // fromQueue: forceAdvance + planDate so backend clears 提前/到期 after a pass.
      const viewDay = planDate || new Date().toISOString().slice(0, 10);
      void completeStudy({
        resourceType: 'question',
        resourceId: question.id,
        isCorrect: submission.isCorrect ?? undefined,
        // Explicit quality: correct ≈ 熟悉(4), wrong ≈ 不会(0).
        quality:
          submission.isCorrect === true ? 4 : submission.isCorrect === false ? 0 : undefined,
        responseTime: 0,
        source: fromQueue ? 'today_queue' : 'quiz',
        planItemId: planItemId && planResourceId === question.id ? planItemId : undefined,
        // Always send a view day for queue clears (today if missing).
        planDate: fromQueue ? viewDay : planDate,
        scheduleId: scheduleIdFromQuery,
        forceAdvance: submission.isCorrect != null && (fromQueue || submission.isCorrect)
      })
        .then((syncResult) => {
          const next = syncResult.srs?.nextReview;
          const nextDay = next && next.length >= 10 ? next.slice(0, 10) : null;
          if (syncResult.skippedSrs === 'not_enrolled') {
            if (fromQueue) Message.info('本题未加入记忆曲线，仅记录答题');
            return;
          }
          if (submission.isCorrect === true && nextDay) {
            Message.success(`答对，已掌握推进；下次约 ${nextDay}（应已离开今日队列）`);
          } else if (submission.isCorrect === false && nextDay) {
            Message.warning(`答错，按「不会」缩短间隔，下次约 ${nextDay}（可能仍在今日队列）`);
          }
          // Refetch queue so 提前 disappears without manual refresh.
          void queryClient.invalidateQueries({ queryKey: ['study-today'] });
          void queryClient.invalidateQueries({ queryKey: ['today'] });
          void queryClient.invalidateQueries({ queryKey: ['review-due'] });
          void queryClient.invalidateQueries({ queryKey: ['study-plans'] });
        })
        .catch(() => {
          /* best-effort; do not block quiz */
        });
    } catch (error) {
      Message.error(friendlyMessage(error, '提交失败，请稍后重试'));
    } finally { setSubmitting(false); }
  };

  const showQuestion = (nextIndex: number): void => {
    if (!session) return;
    const nextEntry = curveQueue[nextIndex];
    if (!nextEntry) return;
    const saved = answerStates[nextEntry.entryId];
    setIndex(nextIndex);
    setSelected(saved?.selected ?? []);
    setTextAnswer(saved?.textAnswer ?? '');
    setResult(saved?.result);
  };

  const openSessionRecommend = (): void => {
    if (recommendShownRef.current) return;
    recommendShownRef.current = true;
    const latestByQuestion = new Map<number, boolean | null>();
    const wrongIds = new Set<number>();
    for (const entry of curveQueue) {
      const state = answerStates[entry.entryId];
      if (!state) continue;
      latestByQuestion.set(entry.resourceId, state.result.isCorrect);
      if (state.result.isCorrect === false) wrongIds.add(entry.resourceId);
    }
    const answered = [...latestByQuestion.entries()].map(([questionId, isCorrect]) => ({
      questionId,
      isCorrect
    }));
    const wrongQuestionIds = [...wrongIds];
    setRecommendPayload({ wrongQuestionIds, answered });
    setRecommendVisible(true);
  };

  const next = (): void => {
    if (!session) return;
    if (index >= curveQueue.length - 1) {
      if (dayQueueMode && finishDayQueueStep(navigate)) {
        return;
      }
      Message.success('本轮练习完成');
      openSessionRecommend();
      return;
    }
    showQuestion(index + 1);
  };

  const previous = (): void => {
    if (!session || index === 0) return;
    showQuestion(index - 1);
  };

  const jump = (nextIndex: number): void => { showQuestion(nextIndex); };

  const openPlanForQuestions = (items: Question[]): void => {
    if (!items.length) {
      Message.warning('请先选择要加入计划的题目');
      return;
    }
    setPlanItems(
      items.map((item) => ({
        resourceId: item.id,
        title: truncateTitle(item.title || item.stem || `题目 #${item.id}`)
      }))
    );
    setPlanVisible(true);
  };

  /** 手动把当前题移出错题本（答错会自动重置为未移出）。 */
  const excludeFromWrongBook = (): void => {
    if (!question) return;
    void put(`/api/questions/${question.id}/wrong-excluded`, { excluded: true })
      .then(() => Message.success('已移出错题本，下次答错会重新计入'))
      .catch((error: unknown) => Message.error(friendlyMessage(error, '移出失败，请稍后重试')));
  };

  const setupPlanQuestions = useMemo(() => {
    if (questionIds?.length) {
      // Deep-link / 错题再练：questionsQuery 可能未按 bank 拉取，无题干时用占位标题仍可加入计划。
      const byId = new Map((questionsQuery.data ?? []).map((item) => [item.id, item]));
      return questionIds.map((id) => {
        const found = byId.get(id);
        if (found) return found;
        return {
          id,
          bankId: bankId ?? 0,
          type: 'single' as Question['type'],
          stem: `题目 #${id}`,
          options: []
        };
      });
    }
    const selected = new Set(selectedQuestionIds);
    return (questionsQuery.data ?? []).filter((item) => selected.has(item.id));
  }, [bankId, questionIds, questionsQuery.data, selectedQuestionIds]);

  return <main className="page">
    {dayQueueMode ? <DayQueueSessionBar /> : null}
    <div className="page-heading">
      <div><h1>刷题</h1><p>按筛选与编排顺序练习，提交后查看答案和解析。可用右上角 AI 助手讲解当前题。</p></div>
      <Space>
        <CompletePlanButton
          planItemId={planItemId}
          resourceType={planResourceId ? 'question' : undefined}
          resourceId={planResourceId}
        />
        {!session ? (
          <Button
            icon={<CalendarPlus size={16} />}
            disabled={!setupPlanQuestions.length}
            onClick={() => openPlanForQuestions(setupPlanQuestions)}
          >
            加入计划{setupPlanQuestions.length ? `（${setupPlanQuestions.length}）` : ''}
          </Button>
        ) : null}
        <Button icon={<Sparkles size={16} />} onClick={() => setAiOpen(true)}>问 AI</Button>
        <Button icon={<RotateCcw size={16} />} onClick={resetToSetup}>重新选择</Button>
        {!autoStart || !session ? (
          <Button type="primary" icon={<Play size={16} />} onClick={() => void start()}>开始练习</Button>
        ) : null}
      </Space>
    </div>
    {!session ? <section className="panel study-setup-panel">
      <div className="panel-header"><h2>练习设置</h2></div>
      <div className="panel-body">
        <Space direction="vertical" style={{ width: '100%' }} size="large">
          <div><Text type="secondary">题库</Text><Select style={{ width: '100%', marginTop: 8 }} value={bankId} onChange={(value) => setBankId(Number(value))} placeholder="选择题库">
            {banksQuery.data?.map((bank) => <Select.Option key={bank.id} value={bank.id}>{bank.name}（{bank.questionCount ?? 0} 道题）</Select.Option>)}
          </Select></div>
          {questionIds?.length ? <Tag color="green">{fromBank ? `已选题目：${questionIds.length} 题（可继续调整）` : `错题再练：${questionIds.length} 题`}</Tag> : null}
          {questionsQuery.data?.length ? <AdvancedQuestionSelector filterScope="quiz" questions={questionsQuery.data} selectedIds={selectedQuestionIds} onChange={setSelectedQuestionIds} /> : null}
          {!banksQuery.isLoading && !banksQuery.data?.length && <Empty description="请先在题库页创建并导入题目" />}
        </Space>
      </div>
    </section> : question ? <div className="study-session-layout">
      <aside className="panel question-palette"><div className="panel-header"><h2>题号跳转</h2></div><div className="panel-body"><div className="palette-grid">{curveQueue.map((entry, itemIndex) => {
        const entryState = answerStates[entry.entryId];
        const statusClass = !entryState ? '' : entryState.result.isCorrect == null ? 'ungraded' : entryState.result.isCorrect ? 'answered' : 'wrong';
        return <button type="button" key={entry.entryId} title={entry.attempt > 0 ? `第 ${entry.attempt + 1} 遍重现` : undefined} className={`palette-item ${itemIndex === index ? 'current' : ''} ${statusClass} ${entry.attempt > 0 ? 'repeat' : ''}`} onClick={() => jump(itemIndex)}>{itemIndex + 1}</button>;
      })}</div><Text type="secondary">蓝色：当前 · 绿色：答对 · 红色：答错 · 灰底：未判分 · 橙色描边：重现题</Text></div></aside>
      <div className="quiz-layout"><div className="quiz-card">
        <div className="quiz-progress"><span>第 {index + 1} / {curveQueue.length} 题</span>{currentEntry && currentEntry.attempt > 0 ? <Tag color="orange">第 {currentEntry.attempt + 1} 遍</Tag> : null}<Tag color={questionTypeColor(question.type)}>{questionTypeLabel(question.type)}</Tag></div>
        <div className="quiz-progress-track" aria-hidden="true"><div className="quiz-progress-fill" style={{ width: `${((index + 1) / Math.max(curveQueue.length, 1)) * 100}%` }} /></div>
        {question.title && <h2 className="question-title">{question.title}</h2>}
        <div className="quiz-stem"><MarkdownContent value={question.stem} /></div>
        {(question.type === 'single' || question.type === 'multiple') && <div className="quiz-options">
          {question.options.map((option) => {
            const isCorrect = result?.isCorrect != null && result.correctAnswer.split(',').some((key) => key.trim().toUpperCase() === option.key.trim().toUpperCase());
            const isWrong = result?.isCorrect === false && selected.includes(option.key) && !isCorrect;
            return <button key={option.key} type="button" disabled={Boolean(result)} className={`quiz-option ${selected.includes(option.key) ? 'selected' : ''} ${result && isCorrect ? 'correct' : ''} ${isWrong ? 'wrong' : ''}`} onClick={() => choose(option.key)}>
              <span className="quiz-key">{option.key}</span><MarkdownContent inline value={option.text} />
              {result && isCorrect ? <Check size={17} color="#2ba471" /> : null}
              {isWrong ? <X size={17} color="#f53f3f" /> : null}
            </button>;
          })}
        </div>}
        {question.type === 'true_false' && <div className="true-false-options">
          {([['true', '1', '正确'], ['false', '2', '错误']] as const).map(([val, keyNum, label]) => {
            const isCorrect = result?.isCorrect != null && result.correctAnswer === val;
            const isWrong = result?.isCorrect === false && selected.includes(val) && !isCorrect;
            return <button key={val} type="button" disabled={Boolean(result)} className={`quiz-option true-false-btn ${selected.includes(val) ? 'selected' : ''} ${result && isCorrect ? 'correct' : ''} ${isWrong ? 'wrong' : ''}`} onClick={() => choose(val)}>
              <span className="quiz-key">{keyNum}</span><span>{label}</span>
              {result && isCorrect ? <Check size={17} color="#2ba471" /> : null}
              {isWrong ? <X size={17} color="#f53f3f" /> : null}
            </button>;
          })}
        </div>}
        {question.type === 'fill' && <Input value={textAnswer} onChange={setTextAnswer} disabled={Boolean(result)} status={result?.isCorrect === false ? 'error' : undefined} size="large" placeholder="填写答案" allowClear />}
        {question.type === 'essay' && <><Input.TextArea value={textAnswer} onChange={setTextAnswer} disabled={Boolean(result)} placeholder="写下你的解答；提交后将尝试使用已配置的 AI 模型结合参考答案给出辅助建议" autoSize={{ minRows: 7, maxRows: 16 }} />{!result && <Space direction="vertical" size={4} style={{ width: '100%', marginTop: 12 }}><Input.Password value={masterPassword} onChange={setMasterPassword} placeholder="可选：AI 配置使用主密码时在此输入" /><Text type="secondary">主密码仅保留在当前练习页面，不会写入答案记录。</Text></Space>}</>}
        {result && question.type !== 'essay' && <div className={`feedback ${result.isCorrect === true ? 'feedback-correct' : result.isCorrect === false ? 'feedback-wrong' : ''}`}><strong>{result.isCorrect == null ? (result.grading?.message || '作答已保存，本题暂无标准答案，不计对错。') : result.isCorrect ? '回答正确' : `回答错误，正确答案：${displayAnswer(question.type, result.correctAnswer)}`}</strong><MarkdownContent value={result.analysis || '这道题暂无解析。'} /></div>}
        {result && question.type === 'essay' && <div className={`feedback essay-feedback ${result.gradingStatus === 'ai_suggested' ? 'ai-suggested' : 'ungraded'}`}>
          {result.gradingStatus === 'ai_suggested' && result.grading ? <><strong>AI 辅助建议：{result.grading.suggestedCorrect ? '回答基本符合要点' : '回答仍需完善'}</strong><div className="grading-metrics"><Tag color="arcoblue">建议得分 {Math.round(result.grading.score ?? 0)}</Tag><Tag>置信度 {Math.round((result.grading.confidence ?? 0) * 100)}%</Tag></div><MarkdownContent value={result.grading.explanation || '模型没有提供说明。'} /></> : <strong>{result.grading?.message || '答案已保存，AI 辅助判题不可用。'}</strong>}
          {result.correctAnswer ? <div className="reference-answer"><strong>参考答案</strong><MarkdownContent value={result.correctAnswer} /></div> : <Text type="secondary">本题未提供参考答案，AI 建议仅供复核。</Text>}
          {result.analysis && <MarkdownContent value={result.analysis} />}
        </div>}
        <div className="quiz-actions">
          <Button icon={<FilePlus2 size={16} />} onClick={() => { setNoteQuestion(question); setNoteVisible(true); }}>添加到笔记</Button>
          <Button icon={<CalendarPlus size={16} />} onClick={() => openPlanForQuestions([question])}>加入计划</Button>
          <Button icon={<Sparkles size={16} />} onClick={() => setAiOpen(true)}>AI 讲解</Button>
          {result && (result.isCorrect != null || question.type === 'essay') ? <Button icon={<CheckCircle2 size={16} />} onClick={excludeFromWrongBook}>移出错题本</Button> : null}
          {!result ? <Button key="submit" type="primary" loading={submitting} onClick={() => void submit()}>{question.type === 'essay' ? '提交并请求 AI 辅助判题' : '提交答案'}</Button> : <Button key="next" type="primary" icon={<ChevronRight size={16} />} onClick={next}>{index === curveQueue.length - 1 ? '完成' : '下一题'}</Button>}
        </div>
      </div>
      <div className="quiz-nav-bar">
        <Button type="text" className="quiz-nav-btn" icon={<ChevronLeft size={16} />} disabled={index === 0} onClick={previous}>上一题</Button>
        {!jumpDialogVisible ? <Text type="secondary" className="quiz-nav-hint">{[!result && question ? optionActions.slice(0, question.type === 'true_false' ? 2 : question.options.length).flatMap((id, i) => shortcutConfig[id].length ? [`${describeAccelerators(shortcutConfig[id], '/')} 选${i + 1}`] : []).join('，') : '', shortcutHint].filter(Boolean).join('，')}</Text> : null}
        <Button type="text" className="quiz-nav-btn" disabled={index >= curveQueue.length - 1 && !result} onClick={next}>{index === curveQueue.length - 1 ? '完成' : '下一题'}<ChevronRight size={16} /></Button>
      </div>
    </div></div> : <Empty description="题库中没有可练习的题目" />}
    <QuestionNumberJumpDialog visible={contextActive && jumpDialogVisible && !!session} maxQuestionNumber={curveQueue.length} onJump={jump} onClose={() => setJumpDialogVisible(false)} />
    <AddToNoteModal question={noteQuestion} visible={noteVisible} onClose={() => setNoteVisible(false)} />
    <AddToPlanModal
      visible={planVisible}
      onClose={() => setPlanVisible(false)}
      resourceType="question"
      items={planItems}
      defaultTitle="刷题计划"
    />
    <SessionPlanRecommendModal
      visible={recommendVisible}
      onClose={resetToSetup}
      sessionType="quiz"
      payload={recommendPayload}
    />
  </main>;
}
