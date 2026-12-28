import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Empty, Message, Select, Space, Spin, Tag, Typography } from '@arco-design/web-react';
import { BookOpenCheck, CalendarPlus, CheckCircle2, ChevronLeft, ChevronRight, Eye, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { get } from '../lib/api';
import type { Bank, Question } from '../lib/types';
import { AdvancedQuestionSelector } from '../components/AdvancedQuestionSelector';
import { QuestionNumberJumpDialog } from '../components/QuestionNumberJumpDialog';
import { MarkdownContent } from '../components/markdown/MarkdownRenderer';
import { questionTypeColor, questionTypeLabel } from '../lib/quiz';
import { AddToPlanModal } from '../components/AddToPlanModal';
import { CompletePlanButton } from '../components/CompletePlanButton';
import { DayQueueSessionBar, finishDayQueueStep } from '../components/DayQueueSessionBar';
import { SessionPlanRecommendModal } from '../components/SessionPlanRecommendModal';
import { planScopeFromSearch } from '../lib/planProgress';
import { completeStudy } from '../lib/study';
import { truncateTitle } from '../lib/studyPlan';
import { applyCurveAnswer, buildCurveQueue, deriveStubbornIds, describeSessionCurveConfig, readSessionCurveConfig } from '../lib/sessionCurve';
import type { CurveEntry, CurveItemState, SessionCurveConfig } from '../lib/sessionCurve';
import { SessionCurveSettingsModal } from '../components/SessionCurveSettingsModal';
import type { StubbornCandidate } from '../components/SessionPlanRecommendModal';
import { usePersistSlice } from '../hooks/useViewState';
import { captureIdSet, putScoped, readIdSet, readPageSlice } from '../lib/viewState';
import { useRegisterPageContext } from '../hooks/useRegisterPageContext';
import { questionsToMarkdown } from '../lib/aiContext';
import { clearStudyProgress, loadStudyProgress, saveStudyProgress } from '../lib/practiceProgress';
import { describeAccelerator, describeAccelerators, resolveShortcutAction } from '../lib/shortcuts';
import { gridNeighborIndex } from '../lib/questionNavigation';
import { useUiStore } from '../stores/uiStore';

export function QuestionStudyPage({ contextActive = true }: { contextActive?: boolean } = {}): JSX.Element {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { planItemId, planDate } = planScopeFromSearch(searchParams);
  const queryQuestionIds = useMemo(
    () => searchParams.get('questionIds')?.split(',').map(Number).filter(Boolean) ?? [],
    [searchParams]
  );
  const dayQueueMode = searchParams.get('dayQueue') === '1';
  const planResourceId = queryQuestionIds.length === 1 ? queryQuestionIds[0] : undefined;
  const allowProgressPersistence = !queryQuestionIds.length && !dayQueueMode && planItemId === undefined && planDate === undefined;
  const [initialProgress] = useState(() => (allowProgressPersistence ? loadStudyProgress() : null));
  const queryClient = useQueryClient();
  const banksQuery = useQuery({ queryKey: ['banks'], queryFn: () => get<Bank[]>('/api/banks') });
  const cachedPractice = readPageSlice('practice');
  const [bankId, setBankId] = useState<number | undefined>(initialProgress?.bankId ?? cachedPractice.studyBankId);
  const questionsQuery = useQuery({ queryKey: ['study-questions', bankId], queryFn: () => get<Question[]>(`/api/banks/${bankId}/questions`), enabled: bankId !== undefined });
  const [selectedIds, setSelectedIds] = useState<number[]>(initialProgress?.sessionIds ?? []);
  const [sessionIds, setSessionIds] = useState<number[] | undefined>(initialProgress?.sessionIds);
  const [curveQueue, setCurveQueue] = useState<CurveEntry[]>(initialProgress?.curveQueue ?? []);
  const [curveStates, setCurveStates] = useState<Record<number, CurveItemState>>(initialProgress?.curveStates ?? {});
  const curveConfigRef = useRef(initialProgress?.curveConfig ?? readSessionCurveConfig());
  // 当前会话的循环轮数与背诵设置（弹窗可改，保存写 localStorage）
  const [curveLoops, setCurveLoops] = useState(initialProgress?.curveLoops ?? 1);
  const [curveConfig, setCurveConfig] = useState<SessionCurveConfig>(() => readSessionCurveConfig());
  const [curveSettingsVisible, setCurveSettingsVisible] = useState(false);
  const [index, setIndex] = useState(initialProgress?.index ?? 0);
  const [revealed, setRevealed] = useState(false);
  const [selectedOption, setSelectedOption] = useState<string | null>(null);
  const [remembered, setRemembered] = useState<number[]>(initialProgress?.remembered ?? []);
  const [reviewAgain, setReviewAgain] = useState<number[]>(initialProgress?.reviewAgain ?? []);
  const [planVisible, setPlanVisible] = useState(false);
  const [planItems, setPlanItems] = useState<Array<{ resourceId: number; title: string }>>([]);
  const [recommendVisible, setRecommendVisible] = useState(false);
  const [recommendPayload, setRecommendPayload] = useState<{ reviewAgainIds?: number[]; stubborn?: StubbornCandidate[] }>({});
  const recommendShownRef = useRef(false);
  // 每条已提交的「会/不会」终值：SM-2 以会话最终态为准，判定翻转时以 forceAdvance 覆盖重提
  const [submittedRatings, setSubmittedRatings] = useState<Map<number, boolean>>(
    () => new Map(initialProgress?.submittedRatings ?? [])
  );
  const shortcutConfig = useUiStore((state) => state.shortcutConfig);
  const questionNavigationMode = useUiStore((state) => state.questionNavigationMode);
  const [jumpDialogVisible, setJumpDialogVisible] = useState(false);
  const shortcutHint = useMemo(() => {
    const parts: string[] = [];
    if (shortcutConfig.memorizeReveal.length) parts.push(`${describeAccelerators(shortcutConfig.memorizeReveal, '/')} 显示答案 / 内容`);
    if (shortcutConfig.memorizeAgain.length) parts.push(`${describeAccelerators(shortcutConfig.memorizeAgain, '/')} 不会`);
    if (shortcutConfig.memorizeKnown.length) parts.push(`${describeAccelerators(shortcutConfig.memorizeKnown, '/')} 会`);
    const gridArrows = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
    const prevKeys = questionNavigationMode === 'grid' ? shortcutConfig.memorizePrev.filter((key) => !gridArrows.includes(key)) : shortcutConfig.memorizePrev;
    const nextKeys = shortcutConfig.memorizeNext.filter((key) => !shortcutConfig.memorizeReveal.includes(key)
      && (questionNavigationMode !== 'grid' || !gridArrows.includes(key)));
    if (prevKeys.length) parts.push(`${describeAccelerators(prevKeys, '/')} 上一个`);
    if (nextKeys.length) parts.push(`${describeAccelerators(nextKeys, '/')} 下一个`);
    if (questionNavigationMode === 'grid') parts.push('方向键按网格移动');
    if (shortcutConfig.memorizeJump.length) parts.push(`${describeAccelerators(shortcutConfig.memorizeJump, '/')} 按题号跳转`);
    const ai = shortcutConfig.toggleAi[0];
    return `${parts.join('，')}${ai ? ` · ${describeAccelerator(ai)} AI` : ''}`;
  }, [shortcutConfig, questionNavigationMode]);
  const selectionBank = useRef<number>();
  const selectionInitialized = useRef(false);
  /** 记忆勾选已套用的题库：必须是 state，套用同值时 ref 门闩会让写入器不再运行。 */
  const [selectionReady, setSelectionReady] = useState<number | undefined>(undefined);
  const deepLinkStarted = useRef(false);

  const resetStudySession = (): void => {
    if (allowProgressPersistence) clearStudyProgress();
    setSessionIds(undefined);
    setCurveQueue([]);
    setCurveStates({});
    setIndex(0);
    setRevealed(false);
    setSelectedOption(null);
    setRemembered([]);
    setReviewAgain([]);
    setSubmittedRatings(new Map());
    recommendShownRef.current = false;
  };

  useEffect(() => {
    if (!allowProgressPersistence || !sessionIds?.length || !curveQueue.length) return;
    saveStudyProgress({
      bankId,
      sessionIds,
      curveQueue,
      curveStates,
      curveLoops,
      curveConfig: curveConfigRef.current,
      index,
      remembered,
      reviewAgain,
      submittedRatings: Array.from(submittedRatings.entries())
    });
  }, [allowProgressPersistence, bankId, curveLoops, curveQueue, curveStates, index, remembered, reviewAgain, sessionIds, submittedRatings]);

  /** 开始一轮背题会话：按当前会话曲线配置构建多轮循环出场队列。singleLoop 用于日队列/深链等定时任务场景。 */
  const startSession = (ids: number[], options?: { singleLoop?: boolean }): void => {
    const config = readSessionCurveConfig();
    curveConfigRef.current = config;
    const loops = options?.singleLoop || !config.enabled ? 1 : config.loops;
    setCurveLoops(loops);
    setSessionIds(ids);
    setCurveQueue(buildCurveQueue(ids, loops));
    setCurveStates({});
    setIndex(0);
    setRevealed(false);
    setSelectedOption(null);
    setRemembered([]);
    setReviewAgain([]);
    setSubmittedRatings(new Map());
    recommendShownRef.current = false;
  };

  useEffect(() => { if (bankId === undefined && banksQuery.data?.length) setBankId(banksQuery.data[0].id); }, [bankId, banksQuery.data]);
  useEffect(() => {
    const banks = banksQuery.data;
    if (!banks?.length || bankId === undefined) return;
    if (!banks.some((bank) => bank.id === bankId)) setBankId(undefined);
  }, [bankId, banksQuery.data]);
  useEffect(() => {
    if (!questionsQuery.data) return;
    const available = questionsQuery.data.map((question) => question.id);
    if (!selectionInitialized.current || selectionBank.current !== bankId) {
      selectionInitialized.current = true;
      selectionBank.current = bankId;
      setSelectionReady(bankId);
      // 深链/定时任务会随后覆盖；无记忆时保持「整库都背」的旧默认
      setSelectedIds(readIdSet(cachedPractice.studySelection, bankId, available) ?? available);
      return;
    }
    const availableIds = new Set(available);
    setSelectedIds((ids) => ids.filter((id) => availableIds.has(id)));
  }, [bankId, questionsQuery.data]); // eslint-disable-line react-hooks/exhaustive-deps -- cachedPractice 每次渲染重读

  // Day-queue / deep-link: start memorize session from questionIds once.
  // 定时任务只安排了一次出场，强制单轮，避免同一题在会话内循环多遍。
  useEffect(() => {
    if (!queryQuestionIds.length || deepLinkStarted.current) return;
    deepLinkStarted.current = true;
    setSelectedIds(queryQuestionIds);
    startSession(queryQuestionIds, { singleLoop: true });
  }, [queryQuestionIds]);
  // 日历/今日队列深链带来的 id 清单是「排程」而不是用户勾选，不写入记忆；
  // 本库勾选尚未套用前（selectionReady 不匹配）也不写，避免用旧值覆盖记忆。
  usePersistSlice('practice', queryQuestionIds.length || dayQueueMode || selectionReady !== bankId ? {} : {
    studyBankId: bankId,
    studySelection: putScoped(cachedPractice.studySelection, bankId, captureIdSet(selectedIds, questionsQuery.data?.length ?? 0))
  });

  const byId = useMemo(() => new Map((questionsQuery.data ?? []).map((question) => [question.id, question])), [questionsQuery.data]);
  const currentEntry = curveQueue[index];
  const question = currentEntry ? byId.get(currentEntry.resourceId) : undefined;
  useRegisterPageContext({ kind: 'quiz', title: question ? `背题 · 第 ${index + 1} 题` : '背题（未开始）',
    route: '/memorize', bankId, questionId: question?.id,
    markdown: question ? questionsToMarkdown([{ ...question, answer: revealed ? question.answer : undefined,
      analysis: revealed ? question.analysis : undefined }]) : '',
    selectedIds: question ? undefined : selectedIds
  }, contextActive);

  const jump = (nextIndex: number): void => { setIndex(nextIndex); setRevealed(false); setSelectedOption(null); };

  const openSessionRecommend = (reviewAgainIds: number[], states: Record<number, CurveItemState>): void => {
    if (recommendShownRef.current) return;
    recommendShownRef.current = true;
    const stubborn: StubbornCandidate[] = deriveStubbornIds(states).map((id) => ({
      resourceType: 'question',
      resourceId: id,
      title: truncateTitle(byId.get(id)?.stem || `题目 #${id}`)
    }));
    setRecommendPayload({ reviewAgainIds, stubborn });
    setRecommendVisible(true);
  };

  const scheduleIdFromQuery = Number(searchParams.get('scheduleId')) || undefined;
  const fromQueue = searchParams.get('fromQueue') === '1' || dayQueueMode;

  const rateQuality = (quality: number): void => {
    if (!question) return;
    const known = quality >= 3;
    setRemembered((ids) =>
      known ? [...new Set([...ids, question.id])] : ids.filter((id) => id !== question.id)
    );
    const nextReviewAgain = known
      ? reviewAgain.filter((id) => id !== question.id)
      : [...new Set([...reviewAgain, question.id])];
    setReviewAgain(nextReviewAgain);

    // SM-2 记「会话最终态」：首次评分提交；判定翻转（不会↔会）时 forceAdvance 覆盖到期日；
    // 同一判定重复出现（如多轮都答对）不再提交，避免单会话过度推进曲线。
    const lastSubmitted = submittedRatings.get(question.id);
    if (lastSubmitted === undefined || lastSubmitted !== known) {
      setSubmittedRatings((prev) => new Map(prev).set(question.id, known));
      void completeStudy({
        resourceType: 'question',
        resourceId: question.id,
        quality,
        source: fromQueue ? 'today_queue' : 'memorize',
        planItemId: planItemId && planResourceId === question.id ? planItemId : undefined,
        planDate,
        scheduleId: scheduleIdFromQuery,
        // From calendar curve queue: always advance (补做); 会话内改判: 覆盖式推进
        forceAdvance: fromQueue || lastSubmitted !== undefined
      })
        .then((result) => {
          const next = result.srs?.nextReview;
          if (next && next.length >= 10) {
            Message.success(`已记录掌握度，下次约 ${next.slice(0, 10)}`);
          }
        })
        .catch(() => {
          /* best-effort */
        })
        .finally(() => {
          void queryClient.invalidateQueries({ queryKey: ['review-due'] });
          void queryClient.invalidateQueries({ queryKey: ['study-today'] });
        });
    }

    // 会话内记忆曲线：答错（不会）延迟重现，答对（会）推进。
    const curve = applyCurveAnswer(curveQueue, index, known, curveStates, curveConfigRef.current);
    setCurveQueue(curve.entries);
    setCurveStates(curve.states);

    if (index < curve.entries.length - 1) {
      jump(index + 1);
    } else if (dayQueueMode && finishDayQueueStep(navigate)) {
      return;
    } else {
      Message.success(curveLoops > 1 ? `全部 ${curveLoops} 轮背题完成` : '本轮背题完成');
      openSessionRecommend(nextReviewAgain, curve.states);
    }
  };

  /** 二元评分：会 → quality 4；不会 → quality 0。 */
  const rateBinary = (known: boolean): void => {
    rateQuality(known ? 4 : 0);
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!contextActive || !sessionIds?.length || !question || !currentEntry) return;
      const target = event.target;
      if (target instanceof HTMLElement && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)) return;
      if (target instanceof HTMLElement && target.tagName === 'BUTTON' && (event.key === 'Enter' || event.key === ' ')) return;

      if (questionNavigationMode === 'grid' && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
        event.preventDefault();
        const nextIndex = gridNeighborIndex(index, event.key as 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight', curveQueue.length);
        if (nextIndex !== null) jump(nextIndex);
        return;
      }
      const rated = curveStates[question.id]?.lastRatedEntryId === currentEntry.entryId;
      const action = resolveShortcutAction(event, shortcutConfig, [
        ...(!revealed ? ['memorizeReveal' as const] : []),
        ...(revealed && !rated ? ['memorizeAgain' as const, 'memorizeKnown' as const] : []),
        'memorizeNext', 'memorizePrev', 'memorizeJump'
      ]);
      if (action === 'memorizeJump') {
        event.preventDefault();
        setJumpDialogVisible(true);
        return;
      }
      if (!action) return;
      if (action === 'memorizeReveal') {
        event.preventDefault();
        setRevealed(true);
      } else if (action === 'memorizeAgain' || action === 'memorizeKnown') {
        event.preventDefault();
        rateBinary(action === 'memorizeKnown');
      } else if (action === 'memorizeNext') {
        if (event.key === 'Enter' && !rated) return;
        event.preventDefault();
        if (index < curveQueue.length - 1) jump(index + 1);
      } else if (action === 'memorizePrev') {
        if (index > 0) { event.preventDefault(); jump(index - 1); }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const openPlanForQuestions = (items: Question[]): void => {
    setPlanItems(items.map((item) => ({ resourceId: item.id, title: truncateTitle(item.stem || `题目 #${item.id}`) })));
    setPlanVisible(true);
  };

  /** 题号跳转面板：多轮循环时按轮次分组，轮内按出场顺序编号。 */
  const renderPalette = (): JSX.Element => {
    const rounds = [...new Set(curveQueue.map((entry) => entry.round))].sort((a, b) => a - b);
    return <div>{rounds.map((round) => {
      const positions = curveQueue.map((entry, itemIndex) => ({ entry, itemIndex })).filter(({ entry }) => entry.round === round);
      return <div key={round} className="palette-round">
        {curveLoops > 1 ? <div className="palette-round-title">第 {round + 1} / {curveLoops} 轮</div> : null}
        <div className="palette-grid">{positions.map(({ entry, itemIndex }, position) => <button type="button" key={entry.entryId} title={entry.attempt > 0 ? `第 ${entry.attempt + 1} 遍重现` : `第 ${round + 1} 轮 · 第 ${position + 1} 题`} className={`palette-item ${itemIndex === index ? 'current' : ''} ${remembered.includes(entry.resourceId) ? 'known' : ''} ${reviewAgain.includes(entry.resourceId) ? 'review' : ''} ${entry.attempt > 0 ? 'repeat' : ''}`} onClick={() => jump(itemIndex)}>{position + 1}</button>)}</div>
      </div>;
    })}</div>;
  };

  return <main className="page">
    {dayQueueMode ? <DayQueueSessionBar /> : null}
    <div className="page-heading">
      <div><h1>背题</h1><p>先回忆再揭示答案，用记忆曲线巩固。</p></div>
      <Space>
        {sessionIds ? <Button icon={<RotateCcw size={16} />} onClick={resetStudySession}>重新选择</Button> : null}
        <CompletePlanButton
          planItemId={planItemId}
          resourceType={planResourceId ? 'question' : undefined}
          resourceId={planResourceId}
        />
      </Space>
    </div>

    {!sessionIds ? <section className="panel study-setup-panel"><div className="panel-header"><h2>选择并编排要背的题目</h2></div><div className="panel-body">
      <Select value={bankId} placeholder="选择题库" onChange={(value) => { setBankId(Number(value)); resetStudySession(); }} style={{ width: 320, marginBottom: 16 }}>{banksQuery.data?.map((bank) => <Select.Option key={bank.id} value={bank.id}>{bank.name}（{bank.questionCount ?? 0} 道）</Select.Option>)}</Select>
      {questionsQuery.data?.length ? <><AdvancedQuestionSelector filterScope="study" questions={questionsQuery.data} selectedIds={selectedIds} onChange={setSelectedIds} /><div className="setup-actions"><Space wrap><Button icon={<SlidersHorizontal size={16} />} onClick={() => setCurveSettingsVisible(true)}>记忆曲线 · {describeSessionCurveConfig(curveConfig)}</Button><Button type="primary" icon={<BookOpenCheck size={16} />} disabled={!selectedIds.length} onClick={() => startSession([...selectedIds])}>开始背题（{selectedIds.length}）</Button></Space></div></> : <Empty description="该题库暂无题目" />}
    </div></section> : questionsQuery.isLoading && !question ? <div style={{ textAlign: 'center', padding: 48 }}><Spin tip="正在恢复背题进度…" /></div> : question ? <><div className="study-session-layout">
      <aside className="panel question-palette"><div className="panel-header"><h2>题号跳转</h2></div><div className="panel-body">{renderPalette()}<Typography.Text type="secondary">绿色：已记住 · 橙色：需复习 · 橙色描边：重现题</Typography.Text></div></aside>
      <div className="study-session-main"><section className="quiz-card memory-card"><div className="quiz-progress"><span>第 {index + 1} / {curveQueue.length} 题</span>{currentEntry && curveLoops > 1 ? <Tag color="blue">第 {currentEntry.round + 1} / {curveLoops} 轮</Tag> : null}{currentEntry && currentEntry.attempt > 0 ? <Tag color="orange">第 {currentEntry.attempt + 1} 遍</Tag> : null}<Tag color={questionTypeColor(question.type)}>{questionTypeLabel(question.type)}</Tag></div><div className="quiz-progress-track" aria-hidden="true"><div className="quiz-progress-fill" style={{ width: `${((index + 1) / Math.max(curveQueue.length, 1)) * 100}%` }} /></div><div className="quiz-stem"><MarkdownContent value={question.stem} /></div>{(question.type === 'single' || question.type === 'multiple') && <div className="quiz-options">{question.options.map((option) => {
        const isSelected = selectedOption === option.key;
        const isCorrectAnswer = question.answer?.split(',').includes(option.key);
        let className = 'quiz-option';
        if (revealed) {
          if (isCorrectAnswer) className += ' correct';
          else if (isSelected) className += ' wrong';
        } else if (isSelected) {
          className += ' selected';
        }
        return (
          <div
            className={className}
            key={option.key}
            onClick={() => { if (!revealed) setSelectedOption(isSelected ? null : option.key); }}
          >
            <span className="quiz-key">{option.key}</span>
            <MarkdownContent inline value={option.text} />
            {revealed && isCorrectAnswer && <CheckCircle2 size={17} color="#2ba471" />}
          </div>
        );
      })}</div>}
        {revealed ? <div className="feedback"><strong>{question.type === 'essay' ? '参考答案' : '答案'}</strong>{question.answer ? <MarkdownContent value={question.type === 'true_false' ? question.answer === 'true' ? '正确' : '错误' : question.answer} /> : <Typography.Text type="secondary">本题未提供参考答案。</Typography.Text>}<MarkdownContent value={question.analysis || '这道题暂无解析。'} /></div> : <div className="memory-cover"><Eye size={20} /><span>先在心里作答，再揭示{question.type === 'essay' ? '参考答案' : '答案'}</span></div>}
        <div className="quiz-actions">
          <Button icon={<ChevronLeft size={16} />} disabled={index === 0} onClick={() => jump(index - 1)}>上一题</Button>
          {!revealed ? (
            <Button type="primary" icon={<Eye size={16} />} onClick={() => setRevealed(true)}>
              揭示答案
            </Button>
          ) : (
            <div className="memory-rating-block">
              <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>
                记住了吗？（不会将按记忆曲线策略重复出现，评分写入跨天记忆曲线）
              </Typography.Text>
              <div className="quality-buttons">
                <button
                  type="button"
                  className="quality-btn quality-0"
                  onClick={() => rateBinary(false)}
                >
                  <span className="quality-label">不会</span>
                </button>
                <button
                  type="button"
                  className="quality-btn quality-4"
                  onClick={() => rateBinary(true)}
                >
                  <span className="quality-label">会</span>
                </button>
              </div>
            </div>
          )}
          <Button icon={<CalendarPlus size={16} />} onClick={() => openPlanForQuestions([question])}>加入计划</Button>
          <Button icon={<ChevronRight size={16} />} disabled={index === curveQueue.length - 1} onClick={() => jump(index + 1)}>下一题</Button>
        </div>
      </section><div className="quiz-nav-bar">{!jumpDialogVisible ? <Typography.Text type="secondary" className="quiz-nav-hint memorize-shortcut-hint">{shortcutHint}</Typography.Text> : null}</div></div>
    </div></> : <Empty description="没有可背诵的题目" />}
    <QuestionNumberJumpDialog visible={contextActive && jumpDialogVisible && !!question} maxQuestionNumber={curveQueue.length} onJump={jump} onClose={() => setJumpDialogVisible(false)} />
    <AddToPlanModal
      visible={planVisible}
      onClose={() => setPlanVisible(false)}
      resourceType="question"
      items={planItems}
      defaultTitle="背题计划"
    />
    <SessionPlanRecommendModal
      visible={recommendVisible}
      onClose={() => {
        setRecommendVisible(false);
        // 会话结束（跳过或写入计划后）清理已保存进度并回到背题初始界面，而不是停在最后一题。
        resetStudySession();
      }}
      sessionType="memorize"
      payload={recommendPayload}
    />
    <SessionCurveSettingsModal
      visible={curveSettingsVisible}
      onClose={() => setCurveSettingsVisible(false)}
      itemCount={selectedIds.length}
      onSaved={(config) => setCurveConfig(config)}
    />
  </main>;
}
