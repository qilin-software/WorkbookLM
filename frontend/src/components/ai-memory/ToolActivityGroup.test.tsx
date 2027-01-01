import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ToolActivityGroup } from './ToolActivityGroup';
import { mergeToolActivities, readToolActivities, settleToolActivities, toolResultText } from '../../lib/toolActivity';
import type { ToolActivity } from '../../lib/toolActivity';

const started: ToolActivity = { sequence: 1, toolName: 'search_memories', state: 'RUNNING', outcome: 'UNKNOWN',
  startedAt: '2026-11-08T01:00:00.000Z', elapsedMs: null, count: 0, availability: null, incomplete: false };
const ended: ToolActivity = { ...started, state: 'FINISHED', outcome: 'OK', count: 2, elapsedMs: 620 };

describe('工具活动折叠和真实结果', () => {
  it('所有类别的工具被关闭后显示未执行，不冒充成功或未知结果', () => {
    const rows = readToolActivities(['read_notebook', 'create_material', 'update_material', 'search_memories', 'send_message', 'delete_memory']
      .map((toolName, i) => ({ ...ended, sequence: i + 1, toolName, outcome: 'DISABLED', count: 0 })));
    render(<ToolActivityGroup activities={rows} active />);
    for (const row of rows) expect(toolResultText(row)).toBe('工具已在设置中关闭，未执行');
    expect(screen.getAllByRole('button', { name: /工具已在设置中关闭，未执行/ })).toHaveLength(6);
    expect(screen.queryByText('执行结果未确认')).not.toBeInTheDocument();
  });

  it('删除结果不再提供死链接，移出错题本仍能打开原题', () => {
    const open = vi.fn();
    const link = 'drill-notebook://material/note/12';
    const rows = readToolActivities([
      { ...ended, toolName: 'read_notebook', sourceLink: link },
      { ...ended, sequence: 2, toolName: 'delete_material', outcome: 'DELETED', sourceLink: link, arguments: '不应展示' }
    ]);
    const view = render(<ToolActivityGroup activities={rows} onOpenMaterial={open} active />);
    fireEvent.click(screen.getByRole('button', { name: /删除学习资料 已删除/ }));
    fireEvent.click(screen.getByRole('button', { name: /读取笔记 本次读取/ }));
    expect(screen.queryByRole('button', { name: '查看资料 ↗' })).not.toBeInTheDocument();
    expect(screen.queryByText('不应展示')).not.toBeInTheDocument();
    // 删除在插话之后，前一段已展开的资料链接也要同步撤下。
    view.rerender(<ToolActivityGroup activities={[rows[0]]} allActivities={rows} onOpenMaterial={open} keepFlat />);
    expect(screen.getByRole('button', { name: /读取笔记 本次读取/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByRole('button', { name: '查看资料 ↗' })).not.toBeInTheDocument();
    const removed = readToolActivities([{ ...ended, sequence: 2, toolName: 'remove_wrong_question', outcome: 'REMOVED', sourceLink: 'drill-notebook://material/question/12' }]);
    view.rerender(<ToolActivityGroup activities={removed} onOpenMaterial={open} active />);
    fireEvent.click(screen.getByRole('button', { name: '查看原题 ↗' }));
    expect(open).toHaveBeenCalledWith('drill-notebook://material/question/12');
    expect(toolResultText({ ...removed[0], outcome: 'DISABLED' })).toContain('未执行');
    expect(toolResultText({ ...removed[0], outcome: 'NO_CHANGE' })).toBe('已不在错题本中');
    view.rerender(<ToolActivityGroup activities={[{ ...removed[0], state: 'UNKNOWN' }]} active />);
    expect(screen.getByText('部分删除结果未确认，请到对应列表核对。')).toBeVisible();
  });

  it('修改资料展示独立结果、版本冲突和未保存草稿，安全来源不包含修改正文', () => {
    const open = vi.fn();
    const saved = readToolActivities([{ ...ended, toolName: 'update_material', outcome: 'UPDATED',
      sourceLink: 'drill-notebook://material/question/12', changes: { answer: '不展示答案' } }]);
    const view = render(<ToolActivityGroup activities={saved} onOpenMaterial={open} />);
    fireEvent.click(screen.getByRole('button', { name: /已更新学习资料/ }));
    fireEvent.click(screen.getByRole('button', { name: /修改学习资料 已更新/ }));
    expect(screen.getByText('当前本地学习资料')).toBeVisible();
    expect(screen.queryByText('不展示答案')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看资料 ↗' }));
    expect(open).toHaveBeenCalledWith('drill-notebook://material/question/12');
    const blocked = readToolActivities([{ ...ended, toolName: 'update_material', outcome: 'DRAFT_UNSAVED', count: 0, incomplete: true }]);
    view.rerender(<ToolActivityGroup activities={blocked} onOpenMaterial={open} />);
    expect(screen.getByRole('button', { name: /修改学习资料 请先保存当前笔记草稿/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: '查看资料 ↗' })).not.toBeInTheDocument();
    expect(toolResultText({ ...blocked[0], outcome: 'CONFLICT' })).toContain('重新读取');
    expect(toolResultText({ ...blocked[0], outcome: 'DUPLICATE' })).toBe('已处理，未重复修改');
    view.rerender(<ToolActivityGroup activities={[{ ...blocked[0], state: 'UNKNOWN', outcome: 'UNKNOWN' }]} />);
    expect(screen.getByText(/部分资料是否已保存尚未确认/)).toBeVisible();
  });

  it('资料保存结果保留安全来源，只有点击才导航，未知写入不能宣称失败', () => {
    const link = 'drill-notebook://material/note/12';
    const open = vi.fn();
    const saved = readToolActivities([{ ...ended, toolName: 'create_material', outcome: 'CREATED', sourceLink: link, arguments: '不展示的正文' }]);
    const view = render(<ToolActivityGroup activities={saved} onOpenMaterial={open} />);
    fireEvent.click(screen.getByRole('button', { name: /已保存学习资料/ }));
    fireEvent.click(screen.getByRole('button', { name: /新增学习资料 已保存/ }));
    expect(screen.getByText('当前本地学习资料')).toBeVisible();
    expect(screen.queryByText('不展示的正文')).not.toBeInTheDocument();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '查看资料 ↗' }));
    expect(open).toHaveBeenCalledWith(link);
    expect(readToolActivities([{ ...saved[0], sourceLink: 'https://example.com/private' }])[0].sourceLink).toBeUndefined();
    view.rerender(<ToolActivityGroup activities={[...saved, { ...started, sequence: 2, toolName: 'create_material', state: 'UNKNOWN' }]} onOpenMaterial={open} />);
    expect(screen.getByText(/部分资料是否已保存尚未确认/)).toBeVisible();
    expect(screen.getByRole('button', { name: '查看资料 ↗' })).toBeVisible();
  });

  it('派发成功只表示受理，等待中的消息不冒充已读回复，点击才打开目标', () => {
    const link = `drill-notebook://session/${'a'.repeat(32)}`;
    const openSession = vi.fn();
    const rows = readToolActivities([
      { ...ended, toolName: 'create_session', outcome: 'CREATED', count: 1, sessionLink: link },
      { ...ended, sequence: 2, toolName: 'read_session', outcome: 'QUEUED', count: 0, incomplete: true }
    ]);
    render(<ToolActivityGroup activities={rows} onOpenSession={openSession} />);
    const group = screen.getByRole('button', { name: /已查询会话状态 · 已新建会话/ });
    expect(group).not.toHaveAccessibleName(/已读取会话/);
    expect(openSession).not.toHaveBeenCalled();
    fireEvent.click(group);
    expect(screen.getByRole('button', { name: /读取会话 目标消息仍在排队，尚无回复/ })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /新建会话 会话已创建，首条消息已提交/ }));
    fireEvent.click(screen.getByRole('button', { name: '打开会话 ↗' }));
    expect(openSession).toHaveBeenCalledWith(link);
    expect(readToolActivities([{ ...ended, sessionLink: 'https://example.com/unsafe', requestId: 'not-a-request' }])[0].sessionLink).toBeUndefined();
  });

  it('会话工具展示真实进度和分页，不沿用记忆结果文案', () => {
    const view = render(<ToolActivityGroup activities={[{ ...started, toolName: 'list_sessions' }]} active />);
    expect(screen.getByRole('status')).toHaveTextContent('正在查找历史会话…');
    const listed = { ...ended, toolName: 'list_sessions' as const, incomplete: true };
    const reading = { ...started, sequence: 2, toolName: 'read_session' as const };
    view.rerender(<ToolActivityGroup activities={[listed, reading]} active />);
    expect(screen.getByRole('status')).toHaveTextContent('正在读取会话…');
    expect(screen.getAllByText('本次找到 2 个会话（分批结果）')[0]).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /查找历史会话 本次找到/ }));
    expect(screen.getAllByText('当前本地数据中的会话')[0]).toBeVisible();
    expect(toolResultText({ ...ended, toolName: 'read_session', incomplete: true })).toBe('本次读取 2 段消息（部分记录）');
    expect(toolResultText({ ...ended, toolName: 'read_session', outcome: 'AMBIGUOUS' })).toBe('找到多个会话，待明确目标');
    expect(toolResultText({ ...ended, toolName: 'read_session', outcome: 'NOT_FOUND' })).toBe('会话不存在或已被删除');
    expect(toolResultText({ ...ended, toolName: 'read_session', outcome: 'STALE' })).toBe('会话历史已变化，需要重新读取');
    expect(toolResultText({ ...ended, toolName: 'read_session', outcome: 'UNAVAILABLE', availability: 'LOCKED' })).toBe('会话需要解锁后读取');
    expect(readToolActivities([listed, reading])[1].toolName).toBe('read_session');
  });
  it('百次工具记录完整保留，读取 20 条不被显示成 15 条', () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ ...ended, sequence: i + 1, count: 20 }));
    expect(readToolActivities(rows)).toHaveLength(100);
    expect(mergeToolActivities([], rows)).toHaveLength(100);
    expect(toolResultText(readToolActivities(rows)[99])).toBe('已返回 20 条');
  });
  it('生成中逐行平铺并显示实时状态，正常完成收成一行摘要；历史默认收起', () => {
    const view = render(<ToolActivityGroup activities={[started]} active />);
    expect(screen.getByRole('button', { name: /检索记忆 执行中/ })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('正在检索记忆…');
    expect(document.querySelector('.ai-tool-heading')).toBeNull();
    view.rerender(<ToolActivityGroup activities={[ended]} active />);
    expect(screen.getByRole('status')).toHaveTextContent('正在等待模型响应…');
    view.rerender(<ToolActivityGroup activities={[ended]} active answering />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(document.querySelector('.is-running')).toBeNull();
    expect(screen.getByRole('button', { name: /检索记忆 已返回 2 条/ })).toBeVisible();
    view.rerender(<ToolActivityGroup activities={[ended]} />);
    const summary = screen.getByRole('button', { name: /已检索记忆.*1 次工具调用 · 0\.6 秒/ });
    expect(summary).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: /检索记忆 已返回 2 条/, hidden: true })).not.toBeVisible();
  });
  it('手动收起优先于后续错误，展开详情优先于自动收起', () => {
    const onDisclosure = vi.fn();
    const view = render(<ToolActivityGroup activities={[started]} active onDisclosure={onDisclosure} />);
    view.rerender(<ToolActivityGroup activities={settleToolActivities([started])} onDisclosure={onDisclosure} />);
    const group = screen.getByRole('button', { name: /部分执行结果未确认/ });
    expect(group).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(group);
    view.rerender(<ToolActivityGroup activities={settleToolActivities([started, { ...started, sequence: 2 }])} onDisclosure={onDisclosure} />);
    expect(group).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(group);
    fireEvent.click(screen.getAllByRole('button', { name: /检索记忆 执行结果未确认/ })[0]);
    view.rerender(<ToolActivityGroup activities={[ended]} onDisclosure={onDisclosure} />);
    expect(screen.getByRole('button', { name: /已检索记忆/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('search_memories')).toBeVisible();
    expect(onDisclosure).toHaveBeenCalledTimes(3);
  });
  it('生成中展开的工具详情在结束后保持可见', () => {
    const view = render(<ToolActivityGroup activities={[ended]} active answering />);
    fireEvent.click(screen.getByRole('button', { name: /检索记忆 已返回 2 条/ }));
    view.rerender(<ToolActivityGroup activities={[ended]} />);
    expect(screen.getByRole('button', { name: /已检索记忆/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('search_memories')).toBeVisible();
  });
  it('中断仅将未确认行收口，已写入数量保留，空结果不显示警告', () => {
    const write = { ...ended, toolName: 'create_memory' as const, outcome: 'CREATED', count: 1 };
    const pending = { ...started, sequence: 2, toolName: 'update_memory' as const };
    const view = render(<ToolActivityGroup activities={[write, pending]} active />);
    view.rerender(<ToolActivityGroup activities={settleToolActivities([write, pending])} />);
    expect(screen.getByRole('button', { name: /新增记忆 已新增 1 条/ })).toBeVisible();
    expect(screen.getByText(/部分写入结果未确认，可到记忆库核对/)).toBeVisible();
    expect(document.querySelector('.is-running')).toBeNull();
    expect(toolResultText({ ...ended, outcome: 'NO_MATCH' })).toBe('未找到相关记忆');
    expect(toolResultText({ ...write, outcome: 'DUPLICATE' })).toBe('已存在，未重复添加');
  });
  it('重复/迟到事件不新增调用或覆盖已确认结果；未知状态和字段安全降级', () => {
    expect(mergeToolActivities([ended], [started, started])).toEqual([ended]);
    expect(mergeToolActivities(settleToolActivities([started]), [ended])).toEqual([ended]);
    const read = readToolActivities([{ ...ended, toolName: 'private-name', outcome: 'private-error', arguments: 'private-body' }]);
    expect(read[0]).toMatchObject({ toolName: 'unknown_tool', outcome: 'UNKNOWN' });
    expect(JSON.stringify(read)).not.toContain('private');
    expect(readToolActivities(null)).toEqual([]);
  });
  it('思考、说明与工具按发生顺序各占一行，收起时只显示一行预览，结束后收成摘要', () => {
    const second = { ...ended, sequence: 2, toolName: 'read_notebook' as const, count: 1 };
    const segments = [
      { anchor: 0, reasoning: '先确认目标\n再决定查什么', text: '我先查一下记忆。', truncated: false },
      { anchor: 1, reasoning: '', text: '再读一下笔记。', truncated: false },
      { anchor: 2, reasoning: '', text: '工具已停止后的说明。', truncated: true }
    ];
    const view = render(<ToolActivityGroup activities={[ended, second]} segments={segments} active answering
      renderText={(value) => <em>{value}</em>} />);
    const items = (): Element[] => [...document.querySelectorAll('.ai-tool-list > li')];
    expect(items().map((item) => item.className)).toEqual(['ai-step is-thought', 'ai-step is-note', 'ai-tool-row',
      'ai-step is-note', 'ai-tool-row', 'ai-step is-note', 'ai-step-note']);
    expect(document.querySelector('.ai-tool-list')).toHaveClass('is-flat');
    const thought = screen.getByRole('button', { name: '思考 先确认目标' });
    expect(thought).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/再决定查什么/)).toBeNull();
    fireEvent.click(thought);
    expect(thought).toHaveAttribute('aria-expanded', 'true');
    expect(items()[0].querySelector('.ai-step-body')).toHaveTextContent('先确认目标 再决定查什么');
    const note = screen.getByRole('button', { name: '说明 我先查一下记忆。' });
    fireEvent.click(note);
    expect(items()[1].querySelector('.ai-step-body em')).toHaveTextContent('我先查一下记忆。');
    expect(items()[6]).toHaveTextContent('（过程文本过长，后续未保存）');
    fireEvent.click(thought);
    fireEvent.click(note);
    view.rerender(<ToolActivityGroup activities={[ended, second]} segments={segments} reasoning="最后再想一下" />);
    const summary = screen.getByRole('button', { name: /已读取学习资料 · 已检索记忆.*思考 2 次 · 2 次工具调用/ });
    expect(summary).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(summary);
    expect(summary).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: '说明 再读一下笔记。', hidden: true })).not.toBeVisible();
    expect(document.querySelector('.ai-tool-list')).not.toHaveClass('is-flat');
  });
  it('正在输出的思考自动展开并跟随到最新，回答开始后收成一行', () => {
    const scrollHeight = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900);
    const view = render(<ToolActivityGroup activities={[]} active reasoning="第一步" />);
    const body = document.querySelector<HTMLElement>('.ai-step-body.is-live')!;
    expect(body).toHaveTextContent('第一步');
    expect(body.scrollTop).toBe(900);
    expect(screen.getByRole('status')).toHaveTextContent('正在思考…');
    expect(screen.getByRole('button', { name: '思考' })).toHaveAttribute('aria-expanded', 'true');
    // 用户在框内上滑后不再被拉回底部
    body.scrollTop = 100;
    fireEvent.scroll(body);
    scrollHeight.mockReturnValue(1200);
    view.rerender(<ToolActivityGroup activities={[]} active reasoning="第一步，第二步" />);
    expect(body.scrollTop).toBe(100);
    scrollHeight.mockRestore();
    view.rerender(<ToolActivityGroup activities={[]} active reasoning="第一步，第二步" answering />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('button', { name: '思考 第一步，第二步' })).toHaveAttribute('aria-expanded', 'false');
    expect(document.querySelector('.ai-step-body')).toBeNull();
  });
  it('思考移入工具步骤时保留手动选择，下一段思考独立展开', () => {
    const view = render(<ToolActivityGroup activities={[]} active reasoning="先查资料" />);
    const button = screen.getByRole('button', { name: '思考' });
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'false');
    view.rerender(<ToolActivityGroup activities={[ended]} active reasoning="确认范围"
      segments={[{ anchor: 0, text: '', reasoning: '先查资料', truncated: false }]} />);
    expect(screen.getByRole('button', { name: '思考 先查资料' })).toBe(button);
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(document.querySelector('.ai-step-body.is-live')).toHaveTextContent('确认范围');
  });
  it('只有一段思考时结束后直接显示「已思考」一行，不套摘要', () => {
    render(<ToolActivityGroup activities={[]} reasoning="先在草稿里想了几步" />);
    expect(document.querySelector('.ai-tool-heading')).toBeNull();
    const row = screen.getByRole('button', { name: '已思考 先在草稿里想了几步' });
    expect(row).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(row);
    expect(document.querySelector('.ai-step-body')).toHaveTextContent('先在草稿里想了几步');
    expect(document.querySelector('.ai-step-body')).not.toHaveClass('is-live');
  });
  it('尚无输出时显示等待状态；另有压缩或重连提示时不重复显示，结束后什么都不留', () => {
    const view = render(<ToolActivityGroup activities={[]} active />);
    expect(screen.getByRole('status')).toHaveTextContent('正在等待模型响应…');
    // 步骤刚收进过程、工具行还没到：显示即将调用工具，而不是回到等待模型。
    const pending = [{ anchor: 0, reasoning: '先查一下', text: '', truncated: false }];
    view.rerender(<ToolActivityGroup activities={[]} segments={pending} active />);
    expect(screen.getByRole('status')).toHaveTextContent('正在调用工具…');
    view.rerender(<ToolActivityGroup activities={[started]} segments={pending} active />);
    expect(screen.getByRole('status')).toHaveTextContent('正在检索记忆…');
    view.rerender(<ToolActivityGroup activities={[ended]} segments={pending} active />);
    expect(screen.getByRole('status')).toHaveTextContent('正在等待模型响应…');
    view.rerender(<ToolActivityGroup activities={[]} active />);
    view.rerender(<ToolActivityGroup activities={[]} active showStatus={false} />);
    expect(document.querySelector('.ai-tool-activity')).toBeNull();
    view.rerender(<ToolActivityGroup activities={[]} />);
    expect(document.querySelector('.ai-tool-activity')).toBeNull();
  });
  it('压缩标识留在压缩发生的位置：之后的步骤排在它下面，没成功的压缩不留标识', () => {
    const second = { ...ended, sequence: 2, toolName: 'read_notebook' as const, count: 1 };
    const segments = [{ anchor: 0, reasoning: '', text: '先查一下记忆。', truncated: false }];
    const items = (): Element[] => [...document.querySelectorAll('.ai-tool-list > li')];
    const view = render(<ToolActivityGroup activities={[ended, second]} segments={segments} active answering
      compactions={[{ tools: 1, segments: 1, completed: true }, { tools: 2, segments: 1 }]} compacting />);
    expect(items().map((item) => item.className)).toEqual(['ai-step is-note', 'ai-tool-row', 'ai-step is-compaction',
      'ai-tool-row', 'ai-step is-compaction']);
    expect(items()[2]).toHaveTextContent('上下文已自动压缩');
    expect(items()[4]).toHaveTextContent('正在压缩上下文…');
    // 结束后第二次压缩没成功：不留标识；第一次仍留在原位，历史里默认展开。
    view.rerender(<ToolActivityGroup activities={[ended, second]} segments={segments}
      compactions={[{ tools: 1, segments: 1, completed: true }, { tools: 2, segments: 1 }]} />);
    expect(items().map((item) => item.className)).toEqual(['ai-step is-note', 'ai-tool-row', 'ai-step is-compaction', 'ai-tool-row']);
    expect(screen.getByRole('button', { name: /2 次工具调用/ })).toHaveAttribute('aria-expanded', 'true');
    // 压缩发生在任何步骤之前：标识排在这一轮内容的最前面。
    view.rerender(<ToolActivityGroup activities={[ended]} compactions={[{ tools: 0, segments: 0, completed: true }]} />);
    expect(items().map((item) => item.className)).toEqual(['ai-step is-compaction', 'ai-tool-row']);
    // 既没成功也不在进行的压缩不留标识。
    view.rerender(<ToolActivityGroup activities={[ended]} compactions={[{ tools: 0, segments: 0 }]} />);
    expect(document.querySelector('.ai-step.is-compaction')).toBeNull();
  });
});
