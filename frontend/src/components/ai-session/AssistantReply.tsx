import { Fragment } from 'react';
import { splitReply } from '../../lib/chatQueue';
import type { ChatMessage } from '../../lib/types';
import { ToolActivityGroup } from '../ai-memory/ToolActivityGroup';
import { MarkdownContent } from '../markdown/MarkdownRenderer';

interface Props {
  item: ChatMessage;
  text: string;
  onSessionLink: (link: string) => void;
  onOpenSession: (link: string) => void;
  onOpenMaterial: (link: string) => void;
  onDisclosure: () => void;
}

/** 插话只改变本轮的显示顺序。导航、复制、插入笔记和重试仍以整轮为单位。 */
export function AssistantReply({ item, text, onSessionLink, onOpenSession, onOpenMaterial, onDisclosure }: Props): JSX.Element {
  const parts = splitReply(text, item.supplements, item);
  const markdown = (value: string) => <MarkdownContent value={value} onSessionLink={onSessionLink} onMaterialLink={onOpenMaterial} />;
  return <>{parts.map((part, index) => {
    if (part.role === 'user') {
      return <div className="chat-supplement" key={part.key}>
        <small>插话 · 已接收</small>
        {part.text && markdown(part.text)}
        {!!part.attachments?.length && <small>{part.attachments.join(' · ')}</small>}
      </div>;
    }
    const active = !!item.streaming && index === parts.length - 1;
    const answering = part.text !== '';
    const hasProcess = active || part.activities.length || part.segments.length || part.reasoning || part.compactions.length;
    return <Fragment key={part.key}>
      {hasProcess ? <ToolActivityGroup
        activities={part.activities} allActivities={item.toolActivities} segments={part.segments} reasoning={part.reasoning}
        active={active} keepFlat={item.streaming} answering={answering}
        showStatus={!item.contextCompacting && !item.recovery}
        compactions={part.compactions} compacting={active && item.contextCompacting}
        renderText={markdown} onOpenSession={onOpenSession} onOpenMaterial={onOpenMaterial} onDisclosure={onDisclosure} /> : null}
      {answering && markdown(part.text)}
      {active && answering && !item.contextCompacting && !item.recovery && !part.activities.some(row => row.state === 'RUNNING')
        ? <span className="chat-stream-cursor" aria-hidden="true" /> : null}
    </Fragment>;
  })}</>;
}
