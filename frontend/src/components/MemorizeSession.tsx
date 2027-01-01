import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, Empty, Message, Tag } from '@arco-design/web-react';
import { ChevronLeft, ChevronRight, Eye } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { applyCurveAnswer, buildCurveQueue, deriveStubbornIds, readSessionCurveConfig } from '../lib/sessionCurve';
import { memorizeProgress, type MemorizeKind, type MemorizeProgressSnapshot } from '../lib/practiceProgress';
import { describeAccelerator, describeAccelerators, resolveShortcutAction } from '../lib/shortcuts';
import { gridDirection, gridHints, gridNeighborIndex } from '../lib/questionNavigation';
import { generateUuidV7 } from '../lib/uuidV7';
import { truncateTitle } from '../lib/studyPlan';
import { useSessionStore } from '../stores/sessionStore';
import { useUiStore } from '../stores/uiStore';
import { finishDayQueueStep } from './DayQueueSessionBar';
import { PracticePalette, PracticeSessionHeader } from './PracticeControls';
import { QuestionNumberJumpDialog } from './QuestionNumberJumpDialog';
import { SessionPlanRecommendModal } from './SessionPlanRecommendModal';

interface MemorizeSessionProps {
  kind: MemorizeKind;
  ids: number[];
  initialProgress?: MemorizeProgressSnapshot | null;
  bankId?: number;
  heading?: string;
  headerAction?: ReactNode;
  persistent?: boolean;
  contextActive?: boolean;
  dialogOpen?: boolean;
  singleLoop?: boolean;
  dayQueueMode?: boolean;
  titleFor: (id: number) => string | undefined;
  tagFor: (id: number) => ReactNode;
  renderCard: (id: number, index: number, revealed: boolean, option: string | null, select: (key: string | null) => void) => ReactNode;
  actionFor?: (id: number) => ReactNode;
  onRate: (id: number, known: boolean, changed: boolean) => void;
  onFinish?: () => void;
}

export function MemorizeSession({
  kind, ids, initialProgress, bankId, heading, headerAction, persistent, contextActive = true,
  dialogOpen, singleLoop, dayQueueMode, titleFor, tagFor, renderCard, actionFor, onRate, onFinish
}: MemorizeSessionProps) {
  const navigate = useNavigate();
  const points = kind === 'knowledge';
  const store = memorizeProgress[kind];
  const [sessionId] = useState(() => initialProgress?.sessionId ?? `${kind}:${generateUuidV7(Date.now())}`);
  const [curveConfig] = useState(() => initialProgress?.curveConfig ?? readSessionCurveConfig());
  const loops = initialProgress?.curveLoops ?? (singleLoop || !curveConfig.enabled ? 1 : curveConfig.loops);
  function fresh() {
    return {
      sessionId, sessionIds: ids, bankId, curveConfig, curveLoops: loops,
      curveQueue: buildCurveQueue(ids, loops), curveStates: {}, index: 0,
      entryRatings: {}, submittedRatings: [], revealed: false, selectedOption: null
    };
  }
  const [progress, setProgress] = useState<Omit<MemorizeProgressSnapshot, 'savedAt' | 'version'>>(
    () => initialProgress ?? fresh()
  );
  const { curveQueue, curveStates, entryRatings, index, revealed, selectedOption } = progress;
  const current = curveQueue[index];
  const available = current && titleFor(current.resourceId) !== undefined;
  const rated = current && entryRatings[current.entryId] !== undefined;
  const last = index === curveQueue.length - 1;
  const remaining = curveQueue.reduce((count, entry) => count + Number(entryRatings[entry.entryId] === undefined), 0);
  const [leaveVisible, setLeaveVisible] = useState(false);
  const [jumpVisible, setJumpVisible] = useState(false);
  const [recommendVisible, setRecommendVisible] = useState(false);
  const [generation, setGeneration] = useState(0);
  const saveWarning = useRef(false);
  const setSessionId = useSessionStore(state => state.setSessionId);
  useEffect(() => {
    if (!persistent || !contextActive) return;
    const saved = store.save(progress);
    if (!saved && !saveWarning.current) Message.warning('本轮进度保存失败，请检查可用空间。');
    saveWarning.current = !saved;
  }, [persistent, contextActive, store, progress]);
  useEffect(() => {
    if (!persistent || !contextActive) return;
    setSessionId(sessionId);
    return () => setSessionId(undefined);
  }, [persistent, contextActive, sessionId, setSessionId]);

  function leave(action: 'end' | 'pause') {
    if (persistent) {
      if (action === 'end') store.clear(sessionId);
      else if (!store.save(progress, 'paused')) {
        Message.error('未能保存本轮进度，请检查可用空间后重试。');
        return;
      }
    }
    setLeaveVisible(false);
    setRecommendVisible(false);
    onFinish?.();
  }

  function jump(next: number) {
    setProgress({ ...progress, index: next, revealed: false, selectedOption: null });
  }
  function reveal() {
    setProgress({ ...progress, revealed: true });
  }
  function finish() {
    if (dayQueueMode && finishDayQueueStep(navigate)) return;
    setRecommendVisible(true);
  }
  function rate(known: boolean) {
    if (!available || !revealed || rated) return;
    const submitted = new Map(progress.submittedRatings);
    const previous = submitted.get(current.resourceId);
    // 同一项各轮独立评分，跨天曲线仅首次和判定翻转时提交。
    if (previous !== known) {
      submitted.set(current.resourceId, known);
      onRate(current.resourceId, known, previous !== undefined);
    }
    const ratings = { ...entryRatings, [current.entryId]: known };
    const curve = applyCurveAnswer(curveQueue, index, known, curveStates, curveConfig, id => ratings[id] !== undefined);
    // 提前跳到末项评分时，接着背漏掉的条目。
    let next = curve.entries.findIndex((entry, i) => i > index && ratings[entry.entryId] === undefined);
    if (next < 0) next = curve.entries.findIndex(entry => ratings[entry.entryId] === undefined);
    setProgress({
      ...progress, curveQueue: curve.entries, curveStates: curve.states, entryRatings: ratings,
      submittedRatings: [...submitted], index: next < 0 ? index : next,
      revealed: next < 0, selectedOption: next < 0 ? selectedOption : null
    });
    if (next < 0) finish();
  }

  const shortcuts = useUiStore(state => state.shortcutConfig);
  const prevAction = points ? 'pointPrev' : 'memorizePrev';
  const nextAction = points ? 'pointNext' : 'memorizeNext';
  const prevLabel = points ? '上一个' : '上一题';
  const nextLabel = points ? '下一个' : '下一题';
  const jumpAction = points ? 'pointJump' : 'memorizeJump';
  const jumpLabel = points ? '按序号跳转' : '按题号跳转';
  const revealLabel = points ? '显示内容' : '揭示答案';
  const hints = useMemo(() => {
    const list: string[] = [];
    function add(keys: string[], label: string) {
      if (keys.length) list.push(`${describeAccelerators(keys, '/')} ${label}`);
    }
    add(shortcuts.memorizeReveal, revealLabel);
    add(shortcuts.memorizeAgain, '不会');
    add(shortcuts.memorizeKnown, '会');
    add(shortcuts[prevAction], prevLabel);
    if (points && last) add(shortcuts.pointFinish, '结束背诵');
    else if (!last) add(shortcuts[nextAction].filter(k => !shortcuts.memorizeReveal.includes(k)), nextLabel);
    list.push(...gridHints(shortcuts, points ? 'point' : 'memorize', points && last));
    add(shortcuts[jumpAction], jumpLabel);
    add(shortcuts.toggleAi, 'AI');
    return list.join('，');
  }, [shortcuts, points, last, nextAction, nextLabel, prevAction, prevLabel, revealLabel, jumpAction, jumpLabel]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!contextActive || !current || leaveVisible || recommendVisible || jumpVisible || dialogOpen || event.isComposing) return;
      const target = event.target;
      if (target instanceof HTMLElement) {
        if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable) return;
        if (target.tagName === 'BUTTON' && !target.matches('.palette-item, .quiz-option')
          && (event.key === 'Enter' || event.key === ' ')) return;
      }
      const direction = gridDirection(event, shortcuts, points ? 'point' : 'memorize');
      if (direction && !(points && last && direction === 'ArrowRight')) {
        event.preventDefault();
        const next = gridNeighborIndex(index, direction, curveQueue.length, curveQueue);
        if (next !== null) jump(next);
        return;
      }
      const action = resolveShortcutAction(event, shortcuts, [
        ...(available && !revealed ? ['memorizeReveal' as const] : []),
        ...(revealed && !rated ? ['memorizeAgain' as const, 'memorizeKnown' as const] : []),
        points && last ? 'pointFinish' : nextAction, prevAction, jumpAction
      ]);
      if (!action) return;
      event.preventDefault();
      if (action === jumpAction) setJumpVisible(true);
      else if (action === 'memorizeReveal') reveal();
      else if (action === 'memorizeAgain' || action === 'memorizeKnown') rate(action === 'memorizeKnown');
      else if (action === 'pointFinish' && !event.repeat) finish();
      else if (action === prevAction && index > 0) jump(index - 1);
      else if (action === nextAction && !last && (event.key !== 'Enter' || rated)) jump(index + 1);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const stubborn = recommendVisible ? deriveStubbornIds(curveStates).map(id => ({
    resourceType: points ? 'knowledge_point' as const : 'question' as const,
    resourceId: id, title: truncateTitle(titleFor(id) || `#${id}`)
  })) : [];
  const reviewAgainIds = progress.submittedRatings.filter(([, known]) => !known).map(([id]) => id);
  const primary = !available ? [] : !revealed ? [[shortcuts.memorizeReveal[0], revealLabel]]
    : rated ? [] : [[shortcuts.memorizeAgain[0], '不会'], [shortcuts.memorizeKnown[0], '会']];

  return <>
    {heading && <PracticeSessionHeader title={heading} sessionKey={generation} mode={kind}
      remaining={persistent ? remaining : 0} leaveVisible={leaveVisible && contextActive}
      setLeaveVisible={setLeaveVisible} onLeave={leave} onRestart={persistent ? () => {
        setProgress(fresh());
        setGeneration(value => value + 1);
      } : undefined}>{headerAction}</PracticeSessionHeader>}
    {current ? <div className="study-session-layout">
      <PracticePalette memorize queue={curveQueue} loops={loops} index={index} jump={jump}
        completed={curveQueue.length - remaining} status={({ entryId }) =>
          entryRatings[entryId] === undefined ? '' : entryRatings[entryId] ? 'known' : 'review'} />
      <div className="study-session-main quiz-layout">
        <section className="quiz-card memory-card">
          <div className="quiz-progress">
            <span>第 {index + 1} / {curveQueue.length} {points ? '个知识点' : '题'}</span>
            {loops > 1 && <Tag color="blue">第 {current.round + 1} / {loops} 轮</Tag>}
            {current.attempt > 0 && <Tag color="orange">第 {current.attempt + 1} 遍</Tag>}
            {tagFor(current.resourceId)}
          </div>
          <div className="quiz-progress-track" aria-hidden="true">
            <div className="quiz-progress-fill" style={{ width: `${(index + 1) / curveQueue.length * 100}%` }} />
          </div>
          {renderCard(current.resourceId, index, revealed, selectedOption, key => setProgress({ ...progress, selectedOption: key }))}
          {available && <>
            {!revealed && <div className="memory-cover"><Eye size={20} />
              {points ? '先回忆要点，再查看内容' : '先在心里作答，再揭示答案'}
            </div>}
            <div className="quiz-actions">
              {actionFor?.(current.resourceId)}
              {!revealed ? <Button type="primary" icon={<Eye size={16} />} onClick={reveal}>{revealLabel}</Button>
                : rated ? <Tag color={entryRatings[current.entryId] ? 'green' : 'orange'}>
                  {entryRatings[current.entryId] ? '已记住' : '需复习'}
                </Tag> : <div className="memory-rating-block">
                  <div className="quality-buttons">
                    <button type="button" className="quality-btn quality-0" onClick={() => rate(false)}><span className="quality-label">不会</span></button>
                    <button type="button" className="quality-btn quality-4" onClick={() => rate(true)}><span className="quality-label">会</span></button>
                  </div>
                </div>}
            </div>
          </>}
        </section>
        <div className="quiz-nav-bar">
          <Button type="text" className="quiz-nav-btn" icon={<ChevronLeft size={16} />} disabled={!index}
            onClick={() => jump(index - 1)}>{prevLabel}</Button>
          {!jumpVisible && <div className="quiz-nav-hint memorize-shortcut-hint" title={hints}>
            {primary.map(([key, label]) => key && <span key={label}><kbd>{describeAccelerator(key)}</kbd> {label}</span>)}
            {!!shortcuts[jumpAction].length && <span><kbd>{describeAccelerators(shortcuts[jumpAction], '/')}</kbd> {jumpLabel}</span>}
          </div>}
          {last ? <Button type="text" className="quiz-nav-btn" onClick={finish}>结束背诵</Button>
            : <Button type="text" className="quiz-nav-btn" onClick={() => jump(index + 1)}>{nextLabel}<ChevronRight size={16} /></Button>}
        </div>
      </div>
    </div> : <Empty description="本轮没有可背诵的内容" />}
    <QuestionNumberJumpDialog visible={jumpVisible && contextActive} maxQuestionNumber={curveQueue.length}
      unit={points ? '序号' : '题号'} onJump={jump} onClose={() => setJumpVisible(false)} />
    <SessionPlanRecommendModal visible={recommendVisible} onClose={() => leave('end')}
      sessionType={points ? 'knowledge' : 'memorize'}
      payload={points ? { pointIds: ids, stubborn } : { reviewAgainIds, stubborn }} />
  </>;
}
