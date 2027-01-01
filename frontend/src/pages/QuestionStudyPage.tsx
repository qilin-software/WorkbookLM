import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Empty, Message, Select, Space, Spin, Tag, Typography } from '@arco-design/web-react';
import { CalendarPlus, CheckCircle2, Play } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { get } from '../lib/api';
import type { Bank, Question } from '../lib/types';
import { AdvancedQuestionSelector } from '../components/AdvancedQuestionSelector';
import { PracticeSettingsHeader } from '../components/PracticeControls';
import { MemorizeSession } from '../components/MemorizeSession';
import { MarkdownContent } from '../components/markdown/MarkdownRenderer';
import { displayAnswer, questionTypeColor, questionTypeLabel } from '../lib/quiz';
import { AddToPlanModal } from '../components/AddToPlanModal';
import { CompletePlanButton } from '../components/CompletePlanButton';
import { DayQueueSessionBar } from '../components/DayQueueSessionBar';
import { planScopeFromSearch } from '../lib/planProgress';
import { completeStudy } from '../lib/study';
import { truncateTitle } from '../lib/studyPlan';
import { readSessionCurveConfig } from '../lib/sessionCurve';
import { usePersistSlice } from '../hooks/useViewState';
import { captureIdSet, putScoped, readIdSet, readPageSlice } from '../lib/viewState';
import { useRegisterPageContext } from '../hooks/useRegisterPageContext';
import { questionsToMarkdown } from '../lib/aiContext';
import { loadStudyProgress } from '../lib/practiceProgress';

function QuestionCard({ question, index, revealed, active, selectedOption, setSelectedOption }: {
  question?: Question; index: number; revealed: boolean; active: boolean;
  selectedOption: string | null; setSelectedOption: (key: string | null) => void;
}) {
  useRegisterPageContext({ kind: 'quiz', title: `背题 · 第 ${index + 1} 题`, route: '/memorize',
    bankId: question?.bankId, questionId: question?.id,
    markdown: question ? questionsToMarkdown([{ ...question, answer: revealed ? question.answer : undefined,
      analysis: revealed ? question.analysis : undefined }]) : ''
  }, active);
  if (!question) return <Empty description="找不到这道题目" />;
  const answer = displayAnswer(question.type, question.answer);
  return <>
    {question.title && <h2 className="question-title">{question.title}</h2>}
    <div className="quiz-stem"><MarkdownContent value={question.stem} /></div>
    {(question.type === 'single' || question.type === 'multiple') && <div className="quiz-options">{question.options.map((option) => {
      const isSelected = selectedOption === option.key;
      const isCorrectAnswer = answer?.split(',').some((key) => key.trim().toUpperCase() === option.key.trim().toUpperCase());
      let className = 'quiz-option';
      if (revealed && answer) {
        if (isCorrectAnswer) className += ' correct';
        else if (isSelected) className += ' wrong';
      } else if (isSelected) {
        className += ' selected';
      }
      return (
        <button type="button" disabled={revealed}
          className={className}
          key={option.key}
          onClick={() => { if (!revealed) setSelectedOption(isSelected ? null : option.key); }}
        >
          <span className="quiz-key">{option.key}</span>
          <MarkdownContent inline value={option.text} />
          {revealed && isCorrectAnswer && <CheckCircle2 size={17} color="#2ba471" />}
        </button>
      );
    })}</div>}
    {revealed && <div className="feedback">
      <strong>{question.type === 'essay' ? '参考答案' : '答案'}</strong>
      {answer ? <MarkdownContent value={answer} /> : <Typography.Text type="secondary">
        {question.type === 'essay' ? '本题未提供参考答案。' : '暂无标准答案，可在题库中补录。'}
      </Typography.Text>}
      <MarkdownContent value={question.analysis || '这道题暂无解析。'} />
    </div>}
  </>;
}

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
  const [initialProgress, setInitialProgress] = useState(() => (allowProgressPersistence ? loadStudyProgress() : null));
  const queryClient = useQueryClient();
  const banksQuery = useQuery({ queryKey: ['banks'], queryFn: () => get<Bank[]>('/api/banks') });
  const cachedPractice = readPageSlice('practice');
  const [bankId, setBankId] = useState<number | undefined>(initialProgress?.bankId ?? cachedPractice.studyBankId);
  const questionsQuery = useQuery({ queryKey: ['study-questions', bankId], queryFn: () => get<Question[]>(`/api/banks/${bankId}/questions`), enabled: bankId !== undefined });
  const [selectedIds, setSelectedIds] = useState<number[]>(initialProgress?.sessionIds ?? []);
  const [sessionIds, setSessionIds] = useState<number[] | undefined>(queryQuestionIds.length ? queryQuestionIds : initialProgress?.sessionIds);
  const [curveConfig, setCurveConfig] = useState(() => readSessionCurveConfig());
  const [planVisible, setPlanVisible] = useState(false);
  const [planItems, setPlanItems] = useState<Array<{ resourceId: number; title: string }>>([]);
  const selectionBank = useRef<number>();
  const selectionInitialized = useRef(false);
  /** 记忆勾选已套用的题库：必须是 state，套用同值时 ref 门闩会让写入器不再运行。 */
  const [selectionReady, setSelectionReady] = useState<number | undefined>(undefined);

  useEffect(() => { if (bankId === undefined && banksQuery.data?.length) setBankId(banksQuery.data[0].id); }, [bankId, banksQuery.data]);
  useEffect(() => {
    const banks = banksQuery.data;
    if (sessionIds || !banks?.length || bankId === undefined) return;
    if (!banks.some((bank) => bank.id === bankId)) setBankId(undefined);
  }, [bankId, banksQuery.data, sessionIds]);
  useEffect(() => {
    if (!questionsQuery.data) return;
    const available = questionsQuery.data.map((question) => question.id);
    if (!selectionInitialized.current || selectionBank.current !== bankId) {
      selectionInitialized.current = true;
      selectionBank.current = bankId;
      setSelectionReady(bankId);
      // 无记忆时保持「整库都背」的默认选择。
      setSelectedIds(readIdSet(cachedPractice.studySelection, bankId, available) ?? available);
      return;
    }
    const availableIds = new Set(available);
    setSelectedIds((ids) => ids.filter((id) => availableIds.has(id)));
  }, [bankId, questionsQuery.data]); // eslint-disable-line react-hooks/exhaustive-deps -- cachedPractice 每次渲染重读

  // 日历/今日队列深链带来的 id 清单是「排程」而不是用户勾选，不写入记忆；
  // 本库勾选尚未套用前（selectionReady 不匹配）也不写，避免用旧值覆盖记忆。
  usePersistSlice('practice', queryQuestionIds.length || dayQueueMode || selectionReady !== bankId ? {} : {
    studyBankId: bankId,
    studySelection: putScoped(cachedPractice.studySelection, bankId, captureIdSet(selectedIds, questionsQuery.data?.length ?? 0))
  });

  const byId = useMemo(() => new Map((questionsQuery.data ?? []).map((question) => [question.id, question])), [questionsQuery.data]);
  useRegisterPageContext({ kind: 'quiz', title: '背题（未开始）', route: '/memorize',
    bankId, markdown: '', selectedIds
  }, contextActive && !sessionIds);

  const scheduleIdFromQuery = Number(searchParams.get('scheduleId')) || undefined;
  const fromQueue = searchParams.get('fromQueue') === '1' || dayQueueMode;

  const openPlanForQuestions = (items: Question[]): void => {
    setPlanItems(items.map((item) => ({ resourceId: item.id, title: truncateTitle(item.title || item.stem || `题目 #${item.id}`) })));
    setPlanVisible(true);
  };

  const heading = banksQuery.data?.find(bank => bank.id === bankId)?.name ?? '背题';
  const plan = <CompletePlanButton planItemId={planItemId} resourceType={planResourceId ? 'question' : undefined}
    resourceId={planResourceId} />;
  const canStart = !!selectedIds.length && selectionReady === bankId && !!questionsQuery.data?.length;
  return <main className="page quiz-page">
    {dayQueueMode && <DayQueueSessionBar />}
    {!sessionIds ? <>
      <div className="page-heading quiz-setup-heading">
        <h1>背题</h1>
        <Space wrap>
          {plan}
          <Button icon={<CalendarPlus size={16} />} disabled={!canStart}
            onClick={() => openPlanForQuestions(selectedIds.flatMap(id => byId.get(id) ?? []))}>
            加入计划{canStart ? `（${selectedIds.length}）` : ''}
          </Button>
          <Button type="primary" icon={<Play size={16} />} disabled={!canStart}
            onClick={() => setSessionIds([...selectedIds])}>开始背题</Button>
        </Space>
      </div>
      <section className="panel study-setup-panel">
        <PracticeSettingsHeader config={curveConfig} onSaved={setCurveConfig} count={selectedIds.length} />
        <div className="panel-body">
          <Space direction="vertical" style={{ width: '100%' }} size="large">
            <div><Typography.Text type="secondary">题库</Typography.Text>
              <Select value={bankId} placeholder="选择题库" onChange={value => setBankId(Number(value))}
                style={{ width: '100%', marginTop: 8 }}>
                {banksQuery.data?.map(bank => <Select.Option key={bank.id} value={bank.id}>
                  {bank.name}（{bank.questionCount ?? 0} 道题）
                </Select.Option>)}
              </Select>
            </div>
            {questionsQuery.data?.length ? <AdvancedQuestionSelector filterScope="study"
              questions={questionsQuery.data} selectedIds={selectedIds} onChange={setSelectedIds} />
              : questionsQuery.isLoading ? <Spin /> : <Empty description="该题库暂无题目" />}
          </Space>
        </div>
      </section>
    </> : <MemorizeSession kind="questions" ids={sessionIds} bankId={bankId} initialProgress={initialProgress}
      persistent={allowProgressPersistence} singleLoop={!allowProgressPersistence} dayQueueMode={dayQueueMode}
      contextActive={contextActive} dialogOpen={planVisible} heading={heading} headerAction={plan}
      titleFor={id => byId.get(id)?.title || byId.get(id)?.stem}
      tagFor={id => {
        const question = byId.get(id);
        return question && <Tag color={questionTypeColor(question.type)}>{questionTypeLabel(question.type)}</Tag>;
      }}
      renderCard={(id, index, revealed, option, select) => questionsQuery.isLoading ? <Spin tip="正在恢复背题进度…" />
        : <QuestionCard question={byId.get(id)} index={index} revealed={revealed} active={contextActive}
          selectedOption={option} setSelectedOption={select} />}
      actionFor={id => <Button icon={<CalendarPlus size={16} />}
        onClick={() => openPlanForQuestions([byId.get(id)!])}>加入计划</Button>}
      onFinish={() => {
        if (!allowProgressPersistence) {
          navigate('/memorize', { replace: true, state: { memorizeTarget: 'questions' } });
          return;
        }
        setInitialProgress(null);
        setSessionIds(undefined);
        setCurveConfig(readSessionCurveConfig());
      }}
      onRate={(id, known, changed) => {
        void completeStudy({
          resourceType: 'question',
          resourceId: id,
          quality: known ? 4 : 0,
          source: fromQueue ? 'today_queue' : 'memorize',
          planItemId: planItemId && planResourceId === id ? planItemId : undefined,
          planDate,
          scheduleId: scheduleIdFromQuery,
          // From calendar curve queue: always advance (补做); 会话内改判: 覆盖式推进
          forceAdvance: fromQueue || changed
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
      }} />}
    <AddToPlanModal
      visible={planVisible}
      onClose={() => setPlanVisible(false)}
      resourceType="question"
      items={planItems}
      defaultTitle="背题计划"
    />
  </main>;
}
