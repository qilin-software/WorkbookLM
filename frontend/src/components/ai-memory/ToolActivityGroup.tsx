import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Brain, Check, ChevronRight, CircleMinus, LoaderCircle, MessageSquare, TriangleAlert } from 'lucide-react';
import { TOOL_NAMES, isDeletionTool, isWebTool, toolLabel, webRouteText, toolDuration, toolGroupTitle, toolResultText, toolStartedAt, toolTone } from '../../lib/toolActivity';
import type { ToolActivity } from '../../lib/toolActivity';
import type { ProcessSegment } from '../../lib/processSegment';
import type { CompactionMark } from '../../lib/aiStream';
import { ContextCompactionStatus } from '../ai-session/ContextCompactionStatus';

interface Props {
  activities: ToolActivity[];
  /** 仅正在生成的最后一段显示实时状态。 */
  active?: boolean;
  /** 插话之前的步骤也保持平铺，整轮完成后再折叠。 */
  keepFlat?: boolean;
  /** 后续步骤删除的资料，在前面各段也不再提供跳转。 */
  allActivities?: ToolActivity[];
  /** 已结束步骤的思考与过渡说明，按 anchor 排在对应工具行之前。 */
  segments?: ProcessSegment[];
  /** 当前（最后）一次模型响应的思考。 */
  reasoning?: string;
  /** 当前响应的回答正文已经开始输出：进度改由回答末尾的光标表示。 */
  answering?: boolean;
  /** 压缩、重连等另有提示时不重复显示状态行。 */
  showStatus?: boolean;
  /** 每次压缩的锚点：标识留在压缩发生的位置，之后产出的步骤排在它下面。 */
  compactions?: CompactionMark[];
  /** 正在压缩：最后一条锚点按运行中显示。 */
  compacting?: boolean;
  /** 过渡说明的渲染方式；不提供时按纯文本显示。 */
  renderText?: (value: string) => ReactNode;
  onDisclosure?: () => void;
  onOpenSession?: (link: string) => void;
  onOpenMaterial?: (link: string) => void;
}

type Step =
  | { kind: 'thought'; key: string; text: string; live: boolean }
  | { kind: 'note'; key: string; text: string }
  | { kind: 'truncated'; key: string }
  | { kind: 'tool'; row: ToolActivity };

function StatusIcon({ tone }: { tone: ReturnType<typeof toolTone> }): JSX.Element {
  const Icon = { running: LoaderCircle, success: Check, neutral: CircleMinus, warning: TriangleAlert }[tone];
  return <Icon size={16} className={`ai-tool-icon is-${tone}`} aria-hidden="true" />;
}

const previewLine = (value: string): string =>
  (value.split('\n').find((line) => line.trim()) ?? '').trim().slice(0, 160);

/** 正在输出的思考限高并跟随到最新；用户在框内上滑后暂停跟随，滑回底部恢复。 */
function ThoughtBody({ id, text, live }: { id: string; text: string; live: boolean }): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  // 顶部已有内容滚出时加渐隐，避免半行文字被生硬截断；直接改类名，不为滚动触发重渲染。
  const markClipped = (el: HTMLDivElement): void => { el.classList.toggle('is-clipped', el.scrollTop > 2); };
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (live && pinned.current) el.scrollTop = el.scrollHeight;
    markClipped(el);
  }, [text, live]);
  return <div id={id} ref={box} className={`ai-step-body${live ? ' is-live' : ''}`}
    onScroll={(event) => {
      const el = event.currentTarget;
      pinned.current = el.scrollHeight - el.clientHeight - el.scrollTop < 24;
      markClipped(el);
    }}>{text}</div>;
}

/**
 * 一轮回答的过程：思考、过渡说明与工具调用按发生顺序各占一行。
 * 折叠选择与服务端快照分开保存，事件更新不会抢走用户正在看的详情。
 */
export function ToolActivityGroup({ activities, allActivities = activities, active = false, keepFlat = false, segments = [], reasoning = '', answering = false,
  showStatus = true, compactions = [], compacting = false, renderText, onDisclosure, onOpenSession, onOpenMaterial }: Props): JSX.Element | null {
  const id = useId();
  const historyOnMount = useRef(!active);
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const [details, setDetails] = useState<Set<number>>(() => new Set());
  const [toggled, setToggled] = useState<Map<string, boolean>>(() => new Map());
  const [now, setNow] = useState(Date.now);
  const runningTool = activities.find((row) => row.state === 'RUNNING');
  const running = runningTool !== undefined;
  const warning = activities.some((row) => toolTone(row) === 'warning');
  const thinking = active && !answering && !running && reasoning.trim() !== '';
  // 步骤已收进过程、对应的工具行还没到：模型已决定调用工具，不再显示为等待模型。
  const lastSequence = activities.at(-1)?.sequence ?? 0;
  const toolsPending = segments.some((segment) => segment.anchor >= lastSequence);
  const statusText = !active || !showStatus ? null
    : runningTool ? `正在${TOOL_NAMES[runningTool.toolName]}…`
      : answering ? null : thinking ? '正在思考…' : toolsPending ? '正在调用工具…' : '正在等待模型响应…';
  const [statusSince, setStatusSince] = useState(Date.now);
  useEffect(() => { setStatusSince(Date.now()); }, [statusText]);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  // 步骤排在序号大于其 anchor 的第一条工具行之前；没有后续工具行的步骤排在末尾。
  // positions 记下每一步之后已有的工具行数与步骤段数，压缩锚点据此把标识插回原位。
  const baseSteps: Step[] = [];
  const positions: Array<{ tools: number; segments: number }> = [];
  let toolsPushed = 0;
  let segmentsPushed = 0;
  const pushSegment = (segment: ProcessSegment): void => {
    const index = segments.indexOf(segment);
    const from = baseSteps.length;
    if (segment.reasoning.trim()) baseSteps.push({ kind: 'thought', key: `s${index}-r`, text: segment.reasoning, live: false });
    if (segment.text.trim()) baseSteps.push({ kind: 'note', key: `s${index}-t`, text: segment.text });
    if (segment.truncated) baseSteps.push({ kind: 'truncated', key: `s${index}-x` });
    segmentsPushed = Math.max(segmentsPushed, index + 1);
    for (let at = from; at < baseSteps.length; at++) positions[at] = { tools: toolsPushed, segments: segmentsPushed };
  };
  activities.forEach((row, index) => {
    const previous = index === 0 ? -1 : activities[index - 1].sequence;
    segments.filter((segment) => segment.anchor >= previous && segment.anchor < row.sequence).forEach(pushSegment);
    baseSteps.push({ kind: 'tool', row });
    toolsPushed = index + 1;
    positions.push({ tools: toolsPushed, segments: segmentsPushed });
  });
  segments.filter((segment) => segment.anchor >= lastSequence).forEach(pushSegment);

  // 压缩标识按锚点插进已结束的步骤之间：锚点满足之后的步骤都排在它下面，当前响应的思考永远在最后。
  const marks = compactions
    .map((mark, index) => ({ mark, index }))
    .filter(({ mark, index }) => mark.completed === true || (compacting && index === compactions.length - 1));
  const insertAfter = (mark: CompactionMark): number => {
    let at = -1;
    for (let step = 0; step < baseSteps.length; step++) {
      const position = positions[step];
      if (position.tools <= mark.tools && position.segments <= mark.segments) at = step;
    }
    return at;
  };
  const pending = marks
    .map(({ mark, index }) => ({ mark, index, at: insertAfter(mark) }))
    .sort((left, right) => left.at - right.at || left.index - right.index);
  type Entry = { kind: 'step'; step: Step } | { kind: 'mark'; key: string; running: boolean; completed: boolean };
  const entries: Entry[] = [];
  let cursor = 0;
  const flush = (at: number): void => {
    while (cursor < pending.length && pending[cursor].at <= at) {
      const { mark, index } = pending[cursor++];
      entries.push({ kind: 'mark', key: `mark-${index}`,
        running: compacting && index === compactions.length - 1 && mark.completed !== true,
        completed: mark.completed === true });
    }
  };
  flush(-1);
  baseSteps.forEach((step, at) => { entries.push({ kind: 'step', step }); flush(at); });
  flush(baseSteps.length - 1);
  // 当前思考转为工具前的步骤时沿用同一行，手动折叠只影响这一步。
  const finalThought: Step | null = reasoning.trim() ? { kind: 'thought', key: `s${segments.length}-r`, text: reasoning, live: thinking } : null;
  if (finalThought) entries.push({ kind: 'step', step: finalThought });
  const steps: Step[] = finalThought ? [...baseSteps, finalThought] : baseSteps;
  const hasMarks = marks.length > 0;

  if (!steps.length && !statusText && !hasMarks) return null;

  const thoughts = steps.filter((step) => step.kind === 'thought').length;
  // 只有一段思考、没有工具：直接显示这一行，不再套一层摘要。只有压缩标识时同理：没有可折叠的步骤。
  const lone = !active && steps.length === 1 && steps[0].kind === 'thought' && !hasMarks;
  const flat = active || keepFlat || lone || (hasMarks && steps.length === 0);
  // 有压缩标识时默认展开：标识的位置只有在时间线里才看得见；用户手动收起后不再自动展开。
  const open = flat || (manualOpen ?? (hasMarks || (!historyOnMount.current && warning)));

  const duration = (row: ToolActivity): string => toolDuration(row.state === 'RUNNING'
    ? row.startedAt ? Math.max(0, now - Date.parse(row.startedAt)) : null : row.elapsedMs);
  // 合计不足 0.1 秒时不在摘要里显示耗时。
  const totalMs = activities.length && activities.every((row) => row.elapsedMs !== null)
    ? activities.reduce((sum, row) => sum + (row.elapsedMs ?? 0), 0) : null;
  const totalDuration = totalMs !== null && totalMs >= 50 ? toolDuration(totalMs) : null;
  const written = activities.some((row) => row.state === 'FINISHED' && ['CREATED', 'UPDATED'].includes(row.outcome));
  const unknownWrite = activities.some((row) => row.state === 'UNKNOWN' && ['create_memory', 'update_memory'].includes(row.toolName));
  const unknownDispatch = activities.some((row) => row.state === 'UNKNOWN' && ['create_session', 'send_message'].includes(row.toolName));
  const unknownMaterial = activities.some((row) => ['create_material', 'update_material'].includes(row.toolName) && (row.state === 'UNKNOWN' || row.outcome === 'UNAVAILABLE'));
  const unknownDeletion = activities.some(row => isDeletionTool(row.toolName) && (row.state === 'UNKNOWN' || row.outcome === 'UNAVAILABLE'));
  const deletedLinks = new Set(allActivities.filter(row => row.toolName === 'delete_material' && row.state === 'FINISHED'
    && ['DELETED', 'DUPLICATE'].includes(row.outcome)).map(row => row.sourceLink));
  const tone = warning ? 'warning' : activities.some((row) => toolTone(row) === 'success') ? 'success' : 'neutral';
  const summary = [thoughts ? `思考 ${thoughts} 次` : null, activities.length ? `${activities.length} 次工具调用` : null, totalDuration]
    .filter(Boolean).join(' · ');
  const statusSeconds = Math.max(0, Math.floor((now - statusSince) / 1000));

  const toggle = (button: HTMLButtonElement, change: () => void): void => {
    onDisclosure?.();
    const scroller = button.closest<HTMLElement>('.ai-drawer-chat');
    const top = button.getBoundingClientRect().top;
    change();
    window.requestAnimationFrame(() => {
      if (scroller && button.isConnected) scroller.scrollTop += button.getBoundingClientRect().top - top;
    });
  };
  // 展开某一行详情的同时固定整组为展开，之后的自动收起不会带走正在看的内容。
  const keepOpen = (): void => setManualOpen(true);

  // 收起的行只保留一行预览，正文在展开时才挂载。
  const textStep = (step: Extract<Step, { kind: 'thought' | 'note' }>): JSX.Element => {
    const live = step.kind === 'thought' && step.live;
    const expanded = toggled.get(step.key) ?? live;
    const label = step.kind === 'note' ? '说明' : lone ? '已思考' : '思考';
    const Icon = step.kind === 'note' ? MessageSquare : Brain;
    return <li key={step.key} className={`ai-step is-${step.kind}`}>
      <button type="button" className="ai-tool-row-button" aria-expanded={expanded} aria-controls={expanded ? `${id}-${step.key}` : undefined}
        onClick={(event) => toggle(event.currentTarget, () => {
          keepOpen();
          setToggled((previous) => new Map(previous).set(step.key, !expanded));
        })}>
        <Icon size={16} className="ai-tool-icon" aria-hidden="true" />
        <span className="ai-step-line"><span className="ai-step-label">{label}</span>
          {expanded ? null : <span className="ai-step-preview">{previewLine(step.text)}</span>}</span>
        <ChevronRight size={13} className={`ai-tool-chevron${expanded ? ' is-open' : ''}`} aria-hidden="true" />
      </button>
      {!expanded ? null : step.kind === 'thought'
        ? <ThoughtBody id={`${id}-${step.key}`} text={step.text} live={live} />
        : <div id={`${id}-${step.key}`} className="ai-step-body is-note">{renderText ? renderText(step.text) : step.text}</div>}
    </li>;
  };

  const toolStep = (row: ToolActivity): JSX.Element => <li key={row.sequence} className="ai-tool-row">
    <button type="button" className="ai-tool-row-button" aria-expanded={details.has(row.sequence)}
      aria-controls={`${id}-${row.sequence}`} onClick={(event) => toggle(event.currentTarget, () => {
        keepOpen();
        setDetails((previous) => {
          const next = new Set(previous);
          if (next.has(row.sequence)) next.delete(row.sequence); else next.add(row.sequence);
          return next;
        });
      })}>
      <StatusIcon tone={toolTone(row)} />
      <span className="ai-tool-copy"><span>{toolLabel(row)}</span>
        <span className={`ai-tool-result${toolTone(row) === 'warning' ? ' is-warning' : ''}`}>{toolResultText(row)}</span></span>
      <span className="ai-tool-time">{duration(row)}</span>
      <ChevronRight size={13} className={`ai-tool-chevron${details.has(row.sequence) ? ' is-open' : ''}`} aria-hidden="true" />
    </button>
    <dl id={`${id}-${row.sequence}`} className="ai-tool-details" hidden={!details.has(row.sequence)}>
      <dt>开始时间</dt><dd>{toolStartedAt(row.startedAt)}</dd>
      <dt>执行耗时</dt><dd>{duration(row)}</dd>
      <dt>{isDeletionTool(row.toolName) || ['create_memory', 'update_memory', 'create_session', 'send_message', 'create_material', 'update_material'].includes(row.toolName) ? '操作范围' : '查询范围'}</dt>
      <dd>{isWebTool(row.toolName) ? '公开互联网；仅发送必要查询或目标网址' : ['list_sessions', 'read_session', 'create_session', 'send_message', 'delete_session'].includes(row.toolName) ? '当前本地数据中的会话'
        : ['create_material', 'update_material', 'delete_material', 'remove_wrong_question', 'search_materials', 'read_current_page', 'read_notebook', 'read_knowledge', 'read_question_bank', 'read_wrong_questions'].includes(row.toolName) ? '当前本地学习资料' : '当前有权访问的记忆'}</dd>
      <dt>执行结果</dt><dd>{toolResultText(row)}{row.incomplete && !isDeletionTool(row.toolName) && !['list_sessions', 'read_session'].includes(row.toolName) ? '（部分结果）' : ''}</dd>
      <dt>工具名称</dt><dd><code>{row.toolName}</code></dd>
      {isWebTool(row.toolName) && row.webRoute?.length ? <><dt>服务路径</dt><dd>{row.webRoute.map((step, index) => <div key={index}>{webRouteText(step)}</div>)}</dd></> : null}
      {row.sessionLink && row.toolName !== 'delete_session' && onOpenSession ? <><dt>目标会话</dt><dd><button type="button" onClick={() => onOpenSession(row.sessionLink!)}>打开会话 ↗</button></dd></> : null}
      {row.sourceLink && row.toolName !== 'delete_material' && !deletedLinks.has(row.sourceLink) && onOpenMaterial ? <><dt>{row.toolName === 'remove_wrong_question' ? '原题' : '保存位置'}</dt><dd><button type="button" onClick={() => onOpenMaterial(row.sourceLink!)}>{row.toolName === 'remove_wrong_question' ? '查看原题' : '查看资料'} ↗</button></dd></> : null}
    </dl>
  </li>;

  return <section className="ai-tool-activity" aria-label="回答过程">
    {flat ? null : <button type="button" className="ai-tool-heading" aria-expanded={open} aria-controls={`${id}-rows`}
      onClick={(event) => toggle(event.currentTarget, () => setManualOpen(!open))}>
      <StatusIcon tone={tone} />
      <span className="ai-tool-copy">
        <span className="ai-tool-title">{activities.length ? toolGroupTitle(activities) : '已处理'}</span>
        <span className="ai-tool-meta">{summary}</span>
      </span>
      <ChevronRight size={14} className={`ai-tool-chevron${open ? ' is-open' : ''}`} aria-hidden="true" />
    </button>}
    <div id={`${id}-rows`} hidden={!open}>
      {entries.length ? <ol className={`ai-tool-list${flat ? ' is-flat' : ''}`}>
        {entries.map((entry) => {
          if (entry.kind === 'mark') {
            return <li key={entry.key} className="ai-step is-compaction">
              <ContextCompactionStatus running={entry.running} completed={entry.completed} />
            </li>;
          }
          const step = entry.step;
          return step.kind === 'tool' ? toolStep(step.row)
            : step.kind === 'truncated' ? <li key={step.key} className="ai-step-note">（过程文本过长，后续未保存）</li>
              : textStep(step);
        })}
      </ol> : null}
      {unknownWrite ? <p className="ai-tool-note">部分写入结果未确认，可到记忆库核对。{written ? '已确认的变更已保留。' : ''}</p> : null}
      {unknownDispatch ? <p className="ai-tool-note">部分消息是否已提交尚未确认，可到会话列表核对。</p> : null}
      {unknownMaterial ? <p className="ai-tool-note">部分资料是否已保存尚未确认，可从资料目录核对。已确认的保存仍然有效。</p> : null}
      {unknownDeletion ? <p className="ai-tool-note">部分删除结果未确认，请到对应列表核对。</p> : null}
    </div>
    {statusText ? <div className="ai-step-status" role="status">
      <LoaderCircle size={16} className="ai-tool-icon is-running" aria-hidden="true" />
      <span>{statusText}</span>
      {statusSeconds >= 1 ? <span className="ai-tool-time">{statusSeconds} 秒</span> : null}
    </div> : null}
  </section>;
}
