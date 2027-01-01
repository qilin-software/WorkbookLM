/**
 * 背知识点会话 × 跨天曲线联动（KMS-*）：
 * SRS 只在首次评分时提交，之后仅当「会/不会」判定翻转才补交一次（forceAdvance），
 * 避免多轮循环把同一张卡在同一天反复推远。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { KnowledgeMemorizeSession } from './KnowledgeMemorizeSession';
import type { KnowledgePoint } from '../../lib/types';
import { useUiStore } from '../../stores/uiStore';

const { completeStudyMock } = vi.hoisted(() => ({ completeStudyMock: vi.fn() }));

vi.mock('../../lib/study', () => ({
  completeStudy: (...args: unknown[]) => completeStudyMock(...args)
}));

vi.mock('../../lib/api', () => ({
  get: vi.fn(() => Promise.resolve({ candidates: [], groups: [] })),
  post: vi.fn(() => Promise.resolve({})),
  put: vi.fn(() => Promise.resolve({})),
  del: vi.fn(() => Promise.resolve({}))
}));

const POINT: KnowledgePoint = {
  id: 1,
  title: '二叉搜索树性质',
  content: '左子树全部小于根，右子树全部大于根。',
  category: '数据结构',
  tags: [],
  questionIds: []
};

async function rate(known: boolean): Promise<void> {
  const reveal = screen.queryByRole('button', { name: '显示内容' });
  if (reveal) {
    await act(async () => {
      fireEvent.click(reveal);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: known ? '会' : '不会' }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function openSession(): void {
  render(
    <MemoryRouter>
      <KnowledgeMemorizeSession points={[POINT]} questions={[]} ids={[1]} />
    </MemoryRouter>
  );
}

describe('KnowledgeMemorizeSession 跨天评分', () => {
  beforeEach(() => {
    localStorage.removeItem('session.curveConfig');
    completeStudyMock.mockReset();
    completeStudyMock.mockResolvedValue({});
  });

  afterEach(() => {
    localStorage.removeItem('session.curveConfig');
  });

  it('当前页快照只在揭示后包含正文，隐藏标签不能覆盖活动页面', () => {
    useUiStore.getState().clearPageContext();
    const view = render(<MemoryRouter><KnowledgeMemorizeSession points={[POINT]} questions={[]} ids={[1]} /></MemoryRouter>);
    expect(useUiStore.getState().pageContext.markdown).not.toContain(POINT.content);
    fireEvent.click(screen.getByRole('button', { name: '显示内容' }));
    expect(useUiStore.getState().pageContext.markdown).toContain(POINT.content);
    view.rerender(<MemoryRouter><KnowledgeMemorizeSession points={[POINT]} questions={[]} ids={[1]} contextActive={false} /></MemoryRouter>);
    expect(useUiStore.getState().pageContext.markdown).toBe('');
  });



  it('仅末题显示结束背诵，返回后可再次前进并手动结束', () => {
    const finish = vi.fn();
    render(<MemoryRouter><KnowledgeMemorizeSession singleLoop points={[POINT, { ...POINT, id: 2, title: '第二个知识点' }]} questions={[]} ids={[1, 2]} onFinish={finish} /></MemoryRouter>);
    expect(screen.queryByText('结束背诵')).toBeNull();
    fireEvent.click(screen.getByText('下一个'));
    expect(screen.getByText('结束背诵').closest('.quiz-nav-bar')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'ArrowRight', repeat: true });
    expect(finish).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.queryByText('结束背诵')).toBeNull();
    fireEvent.click(screen.getByText('下一个'));
    fireEvent.click(screen.getByText('结束背诵'));
    expect(finish).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('右键进入末题，再按一次结束背诵', () => {
    const finish = vi.fn();
    render(<MemoryRouter><KnowledgeMemorizeSession singleLoop points={[POINT, { ...POINT, id: 2, title: '第二个知识点' }]} questions={[]} ids={[1, 2]} onFinish={finish} /></MemoryRouter>);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByText('结束背诵')).toBeInTheDocument();
    expect(finish).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(finish).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('按可见列上下移动，左右自动换行，顺序快捷键可以换行', () => {
    const points = Array.from({ length: 7 }, (_, i) => ({ ...POINT, id: i + 1, title: `知识点${i + 1}` }));
    render(<MemoryRouter><KnowledgeMemorizeSession singleLoop points={points} questions={[]} ids={points.map(p => p.id)} /></MemoryRouter>);
    const press = (key: string) => fireEvent.keyDown(window, { key });
    press('ArrowRight');
    press('ArrowDown');
    expect(screen.getByText('知识点7')).toBeInTheDocument();
    press('ArrowUp');
    expect(screen.getByText('知识点2')).toBeInTheDocument();
    for (let i = 0; i < 4; i++) press('ArrowRight');
    expect(screen.getByText('知识点6')).toBeInTheDocument();
    press('ArrowLeft');
    expect(screen.getByText('知识点5')).toBeInTheDocument();
    press('PageDown');
    expect(screen.getByText('知识点6')).toBeInTheDocument();
  });

  it('shows the active memorization shortcuts below the session', () => {
    openSession();
    const hint = document.querySelector('.memorize-shortcut-hint');
    expect(hint).toBeInTheDocument();
    expect(hint?.closest('.study-session-main')?.querySelector('.quiz-card')).toBeInTheDocument();
    expect(hint).toHaveTextContent('Enter 显示内容');
    expect(hint).toHaveAttribute('title', expect.stringContaining('1 不会，2 会'));
    expect(hint).toHaveAttribute('title', expect.stringContaining('PgUp/P 上一个，PgDn/N 下一个'));
  });
  it('uses practice-style keyboard shortcuts to reveal and rate a knowledge point', async () => {
    openSession();
    await act(async () => { fireEvent.keyDown(window, { key: 'Enter' }); });
    expect(screen.getByText(POINT.content)).toBeTruthy();
    await act(async () => {
      fireEvent.keyDown(window, { key: '2' });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(completeStudyMock).toHaveBeenCalledTimes(1);
    expect(completeStudyMock.mock.calls[0][0]).toMatchObject({ quality: 4 });
  });
  it('submits once on the first rating', async () => {
    openSession();
    await rate(true);
    expect(completeStudyMock).toHaveBeenCalledTimes(1);
    expect(completeStudyMock.mock.calls[0][0]).toMatchObject({
      resourceType: 'knowledge_point',
      resourceId: 1,
      quality: 4,
      source: 'knowledge'
    });
    expect((completeStudyMock.mock.calls[0][0] as { forceAdvance?: boolean }).forceAdvance).toBeFalsy();
  });

  it('re-submits with forceAdvance only when the judgement flips', async () => {
    openSession();
    await rate(false); // 第 1 轮答错 → 本轮内重现
    await rate(true); // 重现条目改判「会」
    expect(completeStudyMock).toHaveBeenCalledTimes(2);
    const first = completeStudyMock.mock.calls[0][0] as { quality: number; forceAdvance?: boolean };
    const second = completeStudyMock.mock.calls[1][0] as { quality: number; forceAdvance?: boolean };
    expect(first.quality).toBe(0);
    expect(second.quality).toBe(4);
    expect(second.forceAdvance).toBe(true);
  });

  it('stays quiet on repeated identical ratings across rounds', async () => {
    openSession();
    await rate(true); // 连对即过关，后续轮次仍会出场
    await rate(true);
    await rate(true);
    expect(completeStudyMock).toHaveBeenCalledTimes(1);
  });
});
