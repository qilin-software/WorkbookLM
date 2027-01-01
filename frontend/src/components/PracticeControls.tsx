import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Modal, Typography } from '@arco-design/web-react';
import { ArrowLeft, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { describeSessionCurveConfig, type CurveEntry, type SessionCurveConfig, type SessionCurveScope } from '../lib/sessionCurve';
import { SessionCurveSettingsModal } from './SessionCurveSettingsModal';

const { Text } = Typography;

export function PracticeSettingsHeader({ config, onSaved, count, scope = 'memorize', scheduled, disabled }: {
  config: SessionCurveConfig;
  onSaved: (config: SessionCurveConfig) => void;
  count: number;
  scope?: SessionCurveScope;
  scheduled?: boolean;
  disabled?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  const summary = describeSessionCurveConfig(config);
  return <div className="panel-header quiz-setup-header">
    <h2>练习设置</h2>
    {scheduled ? <Text type="secondary">计划练习按单轮进行</Text> : <>
      <span className="quiz-curve-summary">{summary}</span>
      <Button icon={<SlidersHorizontal size={16} />} title={summary}
        disabled={disabled} onClick={() => setVisible(true)}>记忆曲线</Button>
      <SessionCurveSettingsModal scope={scope} visible={visible} itemCount={count}
        onSaved={onSaved} onClose={() => setVisible(false)} />
    </>}
  </div>;
}

export function PracticeSessionHeader({ title, sessionKey, disabled, remaining, mode = 'quiz',
  leaveVisible, setLeaveVisible, onLeave, onRestart, children }: {
  title: string;
  sessionKey: string | number;
  disabled?: boolean;
  remaining: number;
  mode?: 'quiz' | 'questions' | 'knowledge';
  leaveVisible: boolean;
  setLeaveVisible: (visible: boolean) => void;
  onLeave: (action: 'end' | 'pause') => void;
  onRestart?: () => void;
  children?: ReactNode;
}) {
  const back = mode === 'knowledge' ? '返回选择知识点' : '返回选题';
  const unit = mode === 'knowledge' ? '个知识点' : '题';
  const records = mode === 'quiz' ? '作答记录' : '评分记录';
  const restart = mode === 'quiz' ? '按原题序和记忆曲线从第 1 题重新开始' : '按原顺序和记忆曲线从头背诵';
  return <>
    <header className="quiz-session-heading">
      <Button icon={<ArrowLeft size={16} />} disabled={disabled}
        title={remaining ? back + '，可选择是否保留本轮进度' : back}
        onClick={() => remaining ? setLeaveVisible(true) : onLeave('end')}>返回</Button>
      <h1 title={title}>{title}</h1>
      {children}
      {/* 重开时移除旧按钮，避免回车再次触发重开。 */}
      {onRestart && <Button key={sessionKey} icon={<RotateCcw size={16} />} disabled={disabled}
        title={`${restart}，清除本轮进度和草稿，保留已提交的${records}`} onClick={onRestart}>重新开始</Button>}
    </header>
    <Modal visible={leaveVisible} title="要保留本轮进度吗？" autoFocus={false}
      style={{ width: 420, maxWidth: 'calc(100vw - 32px)' }} onCancel={() => setLeaveVisible(false)}
      footer={<div className="quiz-leave-actions">
        <Button type="text" onClick={() => setLeaveVisible(false)}>取消</Button>
        <Button onClick={() => onLeave('end')} title={`清除本轮进度和草稿，保留已提交的${records}`}>不保留</Button>
        <Button type="primary" onClick={() => onLeave('pause')}>保留进度</Button>
      </div>}>
      <p className="quiz-leave-copy">还有 {remaining} {unit}{mode === 'quiz' ? '未作答' : '未评分'}。保留进度后，可从右上角「后台任务」继续练习。</p>
      <Text type="secondary">无论如何选择，已提交的{records}都会保留。</Text>
    </Modal>
  </>;
}

export function PracticePalette({ queue, loops, index, disabled, jump, completed, status, memorize }: {
  queue: CurveEntry[];
  loops: number;
  index: number;
  disabled?: boolean;
  jump: (index: number) => void;
  completed: number;
  status: (entry: CurveEntry) => 'known' | 'review' | 'ungraded' | 'answered' | 'wrong' | '';
  memorize?: boolean;
}) {
  const paletteRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const grid = paletteRef.current;
    const active = grid?.querySelector<HTMLElement>('[aria-current="step"]');
    if (!grid || !active) return;
    const top = active.offsetTop;
    const bottom = top + active.offsetHeight;
    if (top < grid.scrollTop) grid.scrollTop = top;
    else if (bottom > grid.scrollTop + grid.clientHeight) grid.scrollTop = bottom - grid.clientHeight;
  }, [index, queue]);

  return <aside className="panel question-palette">
    <div className="panel-header"><h2>{memorize ? '背诵卡' : '答题卡'}</h2>
      <Text type="secondary">{memorize ? '已评' : '已答'} {completed} / {queue.length}</Text>
    </div>
    <div className="panel-body">
      <div className="palette-grid" ref={paletteRef}>{queue.map((entry, i) => (
        <Fragment key={entry.entryId}>
          {loops > 1 && entry.round !== queue[i - 1]?.round && <div className="palette-round-title">第 {entry.round + 1} 轮</div>}
          <button type="button" disabled={disabled} aria-current={i === index ? 'step' : undefined}
            title={entry.attempt > 0 ? `第 ${entry.attempt + 1} 遍重现` : undefined}
            className={`palette-item ${i === index ? 'current' : ''} ${status(entry)} ${entry.attempt > 0 ? 'repeat' : ''}`}
            onClick={() => jump(i)}>{i + 1}</button>
        </Fragment>
      ))}</div>
      <div className="quiz-legend">
        <span>当前</span><span className="correct">{memorize ? '会' : '答对'}</span>
        {memorize ? <span className="review">不会</span> : <>
          <span className="incorrect">答错</span><span className="ungraded">未判分</span>
        </>}
        <span className="repeat">{memorize ? '重现' : '重现题'}</span>
      </div>
    </div>
  </aside>;
}
