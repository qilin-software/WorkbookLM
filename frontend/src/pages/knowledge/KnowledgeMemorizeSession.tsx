import { useMemo } from 'react';
import { Empty, Tag } from '@arco-design/web-react';
import type { KnowledgePoint, Question } from '../../lib/types';
import { MarkdownContent } from '../../components/markdown/MarkdownRenderer';
import { MemorizeSession } from '../../components/MemorizeSession';
import { completeStudy } from '../../lib/study';
import { useRegisterPageContext } from '../../hooks/useRegisterPageContext';
import type { MemorizeProgressSnapshot } from '../../lib/practiceProgress';

export interface KnowledgeMemorizeSessionProps {
  contextActive?: boolean;
  /** 全量知识点（按 id 查找会话条目） */
  points: KnowledgePoint[];
  /** 关联题目展示用 */
  questions: Question[];
  /** 背诵清单（有序） */
  ids: number[];
  /** 日队列/深链等定时任务：强制单轮，避免同一知识点会话内循环多遍 */
  singleLoop?: boolean;
  planItemId?: number;
  planDate?: string;
  planResourceId?: number;
  dayQueueMode?: boolean;
  initialProgress?: MemorizeProgressSnapshot | null;
  bankId?: number;
  heading?: string;
  onFinish?: () => void;
}

function KnowledgeCard({ point, questions, revealed, active }: {
  point?: KnowledgePoint; questions: Question[]; revealed: boolean; active: boolean;
}) {
  useRegisterPageContext({ kind: 'knowledge', title: point?.title ?? '背诵知识点', route: '/knowledge',
    pointId: point?.id, bankId: point?.bankId,
    markdown: point ? `${point.title}\n${revealed ? point.content : '（正文尚未揭示）'}` : '' }, active);
  if (!point) return <Empty description="找不到这个知识点" />;
  return <>
    <h2 className="knowledge-study-title">{point.title}</h2>
    {revealed && <div className="knowledge-study-content">
      <MarkdownContent value={point.content} />
      {point.questionIds.length > 0 && <div className="linked-question-list">
        <strong>关联题目</strong>
        {point.questionIds.map(id => <div key={id}>
          <MarkdownContent inline value={questions.find(question => question.id === id)?.stem ?? `题目 #${id}`} />
        </div>)}
      </div>}
    </div>}
  </>;
}

/** 知识库的定向任务自带返回入口，只有普通背诵使用练习页头和后台进度。 */
export function KnowledgeMemorizeSession({
  points, questions, planItemId, planResourceId, planDate, contextActive = true, ...session
}: KnowledgeMemorizeSessionProps) {
  const byId = useMemo(() => new Map(points.map(point => [point.id, point])), [points]);
  return <MemorizeSession {...session} kind="knowledge" persistent={!session.singleLoop && !!session.heading}
    contextActive={contextActive} titleFor={id => byId.get(id)?.title}
    tagFor={id => {
      const category = byId.get(id)?.category;
      return category && <Tag color="arcoblue">{category}</Tag>;
    }}
    renderCard={(id, _, revealed) => <KnowledgeCard point={byId.get(id)} questions={questions} revealed={revealed} active={contextActive} />}
    onRate={(id, known, changed) => {
      void completeStudy({
        resourceType: 'knowledge_point', resourceId: id, quality: known ? 4 : 0, source: 'knowledge',
        planItemId: planResourceId === id ? planItemId : undefined, planDate, forceAdvance: changed
      }).catch(() => { /* 离线时仍可继续本轮 */ });
    }} />;
}
