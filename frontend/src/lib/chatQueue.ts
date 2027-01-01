import type { CompactionMark, ContextCompaction } from './aiStream';
import type { ProcessSegment } from './processSegment';
import type { ToolActivity } from './toolActivity';

interface ProcessPosition {
  tools: number;
  segments: number;
  compactions: number;
  reasoningOffset: number;
}

export interface ChatSupplement {
  requestId: string;
  state: string;
  userText: string;
  replyOffset: number;
  /** 模型接收插话前的过程位置，旧版本历史只有正文偏移。 */
  processPosition?: ProcessPosition;
  attachments?: string[];
}
export interface QueueItem {
  requestId: string;
  revision: number;
  state: string;
  source: 'human' | 'tool';
  userText: string;
  sequence: number;
  targetRequestId?: string;
  attachments?: { clientId: string; name: string; kind: string }[];
  context?: string;
  error?: string;
}
export interface ChatQueueView {
  sessionId: number;
  items: QueueItem[];
  steering: QueueItem[];
  paused: boolean;
  editingId: string | null;
  itemRevision?: number;
}
export const queueKey = (id?: number) => ['ai-chat-queue', id] as const;

interface ReplyProcess {
  reasoning?: string;
  toolActivities?: ToolActivity[];
  processSegments?: ProcessSegment[];
  contextCompaction?: ContextCompaction;
}

type ReplyPart =
  | { role: 'user'; key: string; text: string; attachments?: string[] }
  | { role: 'assistant'; key: string; text: string; reasoning: string; activities: ToolActivity[];
      segments: ProcessSegment[]; compactions: CompactionMark[] };

const boundary = (value: number, start: number, limit: number): number =>
  Number.isSafeInteger(value) ? Math.min(limit, Math.max(start, value)) : start;

/** 每次接收插话都结束一个展示段。用前一条插话标识下一段，后续插话不会重建已有步骤。 */
export function splitReply(text: string, supplements: ChatSupplement[] = [], process: ReplyProcess = {}): ReplyPart[] {
  const { reasoning = '', toolActivities: activities = [], processSegments: segments = [] } = process;
  const marks = process.contextCompaction?.marks ?? [];
  if (!supplements.some(item => item.state === 'RECEIVED')) {
    return [{ role: 'assistant', key: 'a-initial', text, reasoning, activities, segments, compactions: marks }];
  }
  const end = { tools: activities.length, segments: segments.length, compactions: marks.length, reasoningOffset: reasoning.length };
  let start = { tools: 0, segments: 0, compactions: 0, reasoningOffset: 0 };
  let offset = 0;
  let key = 'a-initial';
  const parts: ReplyPart[] = [];
  const append = (replyEnd: number, position: ProcessPosition): void => {
    // 工具序号和过程 anchor 同为整轮坐标。压缩标识按段内行数定位，要减去此前的行数。
    parts.push({ role: 'assistant', key, text: text.slice(offset, replyEnd),
      reasoning: reasoning.slice(start.reasoningOffset, position.reasoningOffset),
      activities: activities.slice(start.tools, position.tools),
      segments: segments.slice(start.segments, position.segments),
      compactions: marks.slice(start.compactions, position.compactions).map(mark => ({ ...mark,
        tools: Math.max(0, mark.tools - start.tools), segments: Math.max(0, mark.segments - start.segments) })) });
    offset = replyEnd;
    start = position;
  };
  for (const item of supplements) {
    if (item.state !== 'RECEIVED') continue;
    // 旧记录只能确定正文分界，保留原来的已完成步骤，当前思考与运行状态跟随最后一条插话。
    const p = item.processPosition ?? { ...end, reasoningOffset: 0,
      compactions: marks.filter(mark => mark.completed).length };
    append(boundary(item.replyOffset, offset, text.length), {
      tools: boundary(p.tools, start.tools, end.tools),
      segments: boundary(p.segments, start.segments, end.segments),
      compactions: boundary(p.compactions, start.compactions, end.compactions),
      reasoningOffset: boundary(p.reasoningOffset, start.reasoningOffset, end.reasoningOffset)
    });
    parts.push({ role: 'user', key: item.requestId, text: item.userText, attachments: item.attachments });
    key = `a-${item.requestId}`;
  }
  append(text.length, end);
  return parts;
}
