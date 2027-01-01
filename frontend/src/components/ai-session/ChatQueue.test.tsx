import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatQueue } from './ChatQueue';
import type { ChatQueueView, QueueItem } from '../../lib/chatQueue';
import { splitReply } from '../../lib/chatQueue';
const item: QueueItem = { requestId: 'second', revision: 2, state: 'PENDING', source: 'human', userText: '下一条消息', sequence: 2 };
const view: ChatQueueView = { sessionId: 1, items: [item, { ...item, requestId: 'third', userText: '第三条' }], steering: [], paused: false, editingId: null };
function props() { return { sessionId: 1, view, runningId: 'first', retry: vi.fn(), action: vi.fn().mockResolvedValue({ ...view, itemRevision: 3 }), pause: vi.fn().mockResolvedValue(undefined) }; }
describe('贴边队列', () => {
  it('默认只展示第一条，菜单有编辑与移除且移除可撤销', async () => {
    const p = props(); render(<ChatQueue {...p} />);
    expect(screen.queryByText('第三条')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('展开其余 1 条')); expect(screen.getByText('第三条')).toBeVisible();
    fireEvent.click(screen.getAllByRole('button', { name: '待发消息操作' })[0]);
    expect(screen.getByRole('menuitem', { name: '编辑消息' })).toBeVisible();
    fireEvent.click(screen.getByRole('menuitem', { name: '移除消息' }));
    await screen.findByText('已移除');
    fireEvent.click(screen.getByText('撤销'));
    await waitFor(() => expect(p.action).toHaveBeenLastCalledWith(expect.objectContaining({ requestId: 'second', revision: 3 }), 'undo'));
  });
  it('编辑草稿跨会话保留，插话不可发送正在编辑的旧内容，Escape取消', async () => {
    const p = props(); const editView = { ...view, editingId: item.requestId, paused: true };
    const { rerender } = render(<ChatQueue {...p} view={editView} />);
    fireEvent.change(screen.getByRole('textbox', { name: '编辑待发消息' }), { target: { value: '未保存的修改' } });
    expect(screen.getByRole('button', { name: '插话' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '继续发送' })).toBeDisabled();
    rerender(<ChatQueue {...p} sessionId={2} view={{ ...view, sessionId: 2, items: [] }} />);
    rerender(<ChatQueue {...p} view={editView} />);
    expect(screen.getByRole('textbox')).toHaveValue('未保存的修改');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    await waitFor(() => expect(p.action).toHaveBeenCalledWith(item, 'cancelEdit'));
  });
  it('转为插话绑定正在运行的身份，接收未知不提供自动重发', async () => {
    const p = props(); const { rerender } = render(<ChatQueue {...p} />);
    expect(screen.getByRole('button', { name: '插话' })).toHaveAttribute('title', '提交，但不中断模型运行');
    fireEvent.click(screen.getByRole('button', { name: '插话' }));
    await waitFor(() => expect(p.action).toHaveBeenCalledWith(item, 'steer', { targetRequestId: 'first' }));
    rerender(<ChatQueue {...p} view={{ ...view, items: [], steering: [{ ...item, state: 'UNKNOWN' }] }} />);
    expect(screen.getByText('接收未知')).toBeVisible();
    expect(screen.queryByRole('button', { name: '插话' })).not.toBeInTheDocument();
    expect(screen.queryByText('重新发送')).not.toBeInTheDocument();
  });
  it('只把已接收插话按偏移嵌入回复，原段落和附件标记保留', () => {
    expect(splitReply('原答后答', [
      { requestId: 's', userText: '补充', replyOffset: 2, state: 'RECEIVED', attachments: ['例题.md'] },
      { requestId: 'u', userText: '未知', replyOffset: 4, state: 'UNKNOWN' }
    ]).map((p) => [p.role, p.text])).toEqual([['assistant', '原答'], ['user', '补充'], ['assistant', '后答']]);
  });
  it('第二次插话沿用整轮工具序号，压缩标识转换为各段内的位置，空段不重复内容', () => {
    const first = { requestId: 's', userText: '补充一', state: 'RECEIVED', replyOffset: 1,
      processPosition: { tools: 1, segments: 1, compactions: 1, reasoningOffset: 1 } };
    const second = { ...first, requestId: 't', userText: '补充二', replyOffset: 2,
      processPosition: { tools: 2, segments: 2, compactions: 2, reasoningOffset: 2 } };
    const parts = splitReply('甲乙丙', [first, second], {
      reasoning: '一二三',
      toolActivities: [1, 2].map(sequence => ({ sequence, toolName: 'read_notebook', state: 'FINISHED', outcome: 'OK',
        count: 1, startedAt: null, elapsedMs: 0, availability: null, incomplete: false })),
      processSegments: [0, 1].map(anchor => ({ anchor, reasoning: '', text: '说明' + anchor, truncated: false })),
      contextCompaction: { running: true, marks: [
        { tools: 1, segments: 1, completed: true }, { tools: 1, segments: 2, completed: true }, { tools: 2, segments: 2 }
      ] }
    });
    expect(parts.map(p => p.text)).toEqual(['甲', '补充一', '乙', '补充二', '丙']);
    expect(parts[2]).toMatchObject({ reasoning: '二', activities: [{ sequence: 2 }], segments: [{ anchor: 1 }],
      compactions: [{ tools: 0, segments: 1, completed: true }] });
    expect(parts[4]).toMatchObject({ reasoning: '三', activities: [], segments: [], compactions: [{ tools: 0, segments: 0 }] });
  });
  it('快照不完整或位置回退时不会重复输出，旧历史仍保留正文分界', () => {
    const initial = { requestId: 's', userText: '补充', state: 'RECEIVED', replyOffset: 2 };
    const position = { tools: 0, segments: 0, compactions: 0, reasoningOffset: 20 };
    const parts = splitReply('原答后答', [{ ...initial, processPosition: position },
      { ...initial, requestId: 't', replyOffset: -1, processPosition: { ...position, reasoningOffset: 0 } }], { reasoning: '想' });
    expect(parts.filter(p => p.role === 'assistant').map(p => p.text)).toEqual(['原答', '', '后答']);
    expect(parts.flatMap(p => p.role === 'assistant' ? [p.reasoning] : [])).toEqual(['想', '', '']);
    expect(splitReply('原答后答', [initial], { reasoning: '想' })[2]).toMatchObject({ text: '后答', reasoning: '想' });
  });
});
