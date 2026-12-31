import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import type { Question, QuestionOption } from '../../lib/types';
import { MarkdownContent } from '../markdown/MarkdownRenderer';
import { displayAnswer, questionTypeLabel } from '../../lib/quiz';
import { exitNodeSelection } from './EditorChrome';

function snapshotQuestion(attrs: Record<string, unknown>): Partial<Question> {
  const snapshot = attrs.snapshot;
  if (snapshot && typeof snapshot === 'object') return snapshot as Partial<Question>;
  return { id: Number(attrs.questionId) };
}

export function QuestionBlock({ node, selected, view, getPos }: NodeViewProps): JSX.Element {
  const question = snapshotQuestion(node.attrs as Record<string, unknown>);
  const answer = question.type ? displayAnswer(question.type, question.answer) : question.answer;
  const options = Array.isArray(question.options) ? question.options as QuestionOption[] : [];
  return <NodeViewWrapper className={`question-block${selected ? ' is-selected' : ''}`} contentEditable={false} data-question-block="true" onClick={() => exitNodeSelection(view, getPos, node)}>
    <div className="question-block-header"><span>题目快照 · {question.type ? questionTypeLabel(question.type) : '未知题型'}</span><span>#{question.id ?? node.attrs.questionId}</span></div>
    {question.title && <strong className="question-title">{question.title}</strong>}
    <MarkdownContent className="question-block-stem" value={question.stem || '原题目已删除，仅保留题块快照。'} />
    {options.length ? <div className="question-block-options">{options.map((option) => <div key={option.key}><strong>{option.key}.</strong><MarkdownContent inline value={option.text} /></div>)}</div> : null}
    {(question.type || answer || question.analysis) ? <div className="question-block-analysis">{answer ? <strong>{question.type === 'essay' ? '参考答案' : '答案'}：{answer}</strong> : question.type && question.type !== 'essay' ? '暂无标准答案' : null}{question.analysis ? <MarkdownContent value={question.analysis} /> : null}</div> : null}
  </NodeViewWrapper>;
}
