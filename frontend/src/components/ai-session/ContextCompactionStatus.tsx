import { ListCollapse } from 'lucide-react';
import './context-compaction-status.css';

/** 一次压缩的标识：运行中或已成功；没成功的压缩不显示。位置由时间线锚点决定，这里只管内容。 */
export function ContextCompactionStatus({ running, completed }: { running?: boolean; completed?: boolean }): JSX.Element | null {
  if (!running && !completed) return null;
  return <span className="context-compaction-status" role={running ? 'status' : undefined}>
    <ListCollapse size={14} strokeWidth={1.4} aria-hidden="true" />
    <span>{running ? '正在压缩上下文…' : '上下文已自动压缩'}</span>
  </span>;
}
