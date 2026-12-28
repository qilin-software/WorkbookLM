import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { Message } from '@arco-design/web-react';
import { defaultShortcutConfig } from '../lib/shortcuts';
import { useUiStore } from '../stores/uiStore';
import type { Bank, Question, QuizSession, SubmitResult } from '../lib/types';

const { getMock, postMock, putMock, completeStudyMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  putMock: vi.fn(),
  completeStudyMock: vi.fn()
}));

vi.mock('../lib/api', () => ({
  get: (...args: unknown[]) => getMock(...args),
  post: (...args: unknown[]) => postMock(...args),
  put: (...args: unknown[]) => putMock(...args)
}));

vi.mock('../lib/study', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/study')>();
  return {
    ...actual,
    completeStudy: (...args: unknown[]) => completeStudyMock(...args)
  };
});

import { QuestionStudyPage } from './QuestionStudyPage';
import { QuizPage } from './QuizPage';

const SAMPLE_BANKS: Bank[] = [{ id: 1, name: '人工智能题库', questionCount: 3 }];
const SAMPLE_QUESTIONS: Question[] = [
  {
    id: 101,
    bankId: 1,
    type: 'true_false',
    stem: 'AI 模型训练必须依赖标注数据。',
    options: [],
    answer: 'false',
    analysis: '无监督与自监督学习无需人工标注。'
  },
  {
    id: 102,
    bankId: 1,
    type: 'single',
    stem: '梯度下降法用于最小化什么？',
    options: [
      { key: 'A', text: '损失函数' },
      { key: 'B', text: '学习率' }
    ],
    answer: 'A',
    analysis: '梯度下降沿负梯度方向最小化损失函数。'
  },
  {
    id: 103,
    bankId: 1,
    type: 'true_false',
    stem: '过拟合表现为训练集误差低而测试集误差高。',
    options: [],
    answer: 'true',
    analysis: '这是过拟合的典型表现。'
  }
];

function renderQuiz(initialEntry = '/practice', contextActive = true): ReturnType<typeof render> {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <QuizPage contextActive={contextActive} />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  useUiStore.setState({ aiOpen: false, shortcutConfig: defaultShortcutConfig() });
  for (const type of ['success', 'info', 'warning', 'error'] as const) {
    vi.spyOn(Message, type).mockImplementation(() => () => {});
  }
  getMock.mockImplementation((url: string) => {
    if (url === '/api/banks') return Promise.resolve(SAMPLE_BANKS);
    if (url === '/api/banks/1/questions') return Promise.resolve(SAMPLE_QUESTIONS);
    return Promise.resolve([]);
  });
  postMock.mockImplementation((url: string, body: Record<string, unknown>) => {
    if (url === '/api/quiz/sessions') {
      const session: QuizSession = { sessionId: '9001', questions: SAMPLE_QUESTIONS };
      return Promise.resolve(session);
    }
    if (url === '/api/quiz/sessions/9001/submit') {
      const q = SAMPLE_QUESTIONS.find((item) => item.id === body.questionId)!;
      const isCorrect = body.userAnswer === q.answer;
      const res: SubmitResult = {
        isCorrect,
        correctAnswer: q.answer ?? '',
        analysis: q.analysis ?? ''
      };
      return Promise.resolve(res);
    }
    return Promise.resolve({});
  });
  completeStudyMock.mockResolvedValue({ skippedSrs: 'not_enrolled' });
});

async function startQuiz(): Promise<void> {
  await screen.findByText('AI 模型训练必须依赖标注数据。');
  fireEvent.click(screen.getByRole('button', { name: '开始练习' }));
  await screen.findByText('第 1 / 3 题');
}

describe('QuizPage — 错题标红与下一题交互', () => {
  it('未判分保留选择和解析，不标对错、不重现、不自动评分', async () => {
    renderQuiz();
    await startQuiz();
    const selected = screen.getByRole('button', { name: /错误/ });
    fireEvent.click(selected);
    postMock.mockResolvedValueOnce({ isCorrect: null, gradingStatus: 'ungraded', correctAnswer: '', analysis: '独立解析' });
    fireEvent.click(screen.getByRole('button', { name: '提交答案' }));
    await screen.findByText(/暂无标准答案/);
    expect(screen.getByText('独立解析')).toBeInTheDocument();
    expect(selected).toHaveClass('selected');
    expect(document.querySelector('.quiz-option.wrong, .quiz-option.correct, .feedback-wrong, .feedback-correct')).toBeNull();
    expect(document.querySelectorAll('.palette-item')).toHaveLength(3);
    expect(document.querySelector('.palette-item.current')).toHaveClass('ungraded');
    expect(screen.queryByText('移出错题本')).toBeNull();
    expect(completeStudyMock).toHaveBeenCalledOnce();
    const sync = completeStudyMock.mock.calls[0][0];
    expect(sync.quality).toBeUndefined();
    expect(sync.isCorrect).toBeUndefined();
    expect(sync.forceAdvance).toBe(false);
  });

  it('背题揭示缺答案的选项时不标错，保留自主评分', async () => {
    getMock.mockImplementation(async (url: string) => url === '/api/banks' ? SAMPLE_BANKS : [{ ...SAMPLE_QUESTIONS[1], answer: '' }]);
    render(<QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/memorize?questionIds=102']}><QuestionStudyPage /></MemoryRouter>
    </QueryClientProvider>);
    fireEvent.click(await screen.findByText('损失函数'));
    fireEvent.click(screen.getByRole('button', { name: '揭示答案' }));
    await screen.findByText(/暂无标准答案/);
    expect(document.querySelector('.quiz-option.wrong, .quiz-option.correct')).toBeNull();
    expect(completeStudyMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('会'));
    expect(completeStudyMock).toHaveBeenCalledWith(expect.objectContaining({ resourceId: 102, quality: 4 }));
  });

  it('答错判断题时，题号面板标红且错题重现后原题号仍保持红色、重现题以未作答开始', async () => {
    renderQuiz();
    await startQuiz();

    // 选择错误答案「正确」（正确答案为 false）并提交
    const trueBtn = screen.getByRole('button', { name: /正确/ });
    const falseBtn = screen.getByRole('button', { name: /错误/ });
    fireEvent.click(trueBtn);
    fireEvent.click(screen.getByRole('button', { name: '提交答案' }));

    await screen.findByText('回答错误，正确答案：错误');

    // 判断题选项和反馈框均带正确/错误语义样式
    expect(trueBtn.className).toContain('wrong');
    expect(falseBtn.className).toContain('correct');
    const feedback = document.querySelector('.feedback');
    expect(feedback?.className).toContain('feedback-wrong');

    // 题号 1 应标红（.wrong），即使曲线重现已将本题重新排入后续队列（总数由 3 变为 4）
    const paletteButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.palette-item'));
    expect(paletteButtons).toHaveLength(4);
    expect(paletteButtons[0].className).toContain('wrong');
    expect(paletteButtons[0].className).not.toContain('answered');

    // 跳转到重现条目（最后一个槽位）：应以全新未作答状态出现，不带旧结果
    fireEvent.click(paletteButtons[3]);
    await screen.findByText('第 4 / 4 题');
    expect(screen.getByRole('button', { name: '提交答案' })).toBeInTheDocument();
    expect(document.querySelector('.feedback')).toBeNull();

    // 原第 1 题在题号面板中仍然保持红色
    const refreshedPalette = Array.from(document.querySelectorAll<HTMLButtonElement>('.palette-item'));
    expect(refreshedPalette[0].className).toContain('wrong');
  });

  it('未提交时底部下一题按钮与 → / N / PgDn 快捷键均可用，按钮聚焦不阻塞方向键切换', async () => {
    renderQuiz();
    await startQuiz();

    // 未提交时，底部「下一题」按钮即可点击切换
    const bottomNext = screen.getByRole('button', { name: '下一题' });
    expect(bottomNext).not.toBeDisabled();
    fireEvent.click(bottomNext);
    await screen.findByText('第 2 / 3 题');

    // 点击选项按钮使焦点停留在 <button> 上，按 → 仍能切到第 3 题
    const optionA = screen.getByRole('button', { name: /损失函数/ });
    fireEvent.click(optionA);
    optionA.focus();
    fireEvent.keyDown(optionA, { key: 'ArrowRight' });
    await screen.findByText('第 3 / 3 题');

    // 按 ← 返回第 2 题
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    await screen.findByText('第 2 / 3 题');

    // 按 N 切到第 3 题
    fireEvent.keyDown(window, { key: 'n' });
    await screen.findByText('第 3 / 3 题');

    // 按 PgUp 回到第 2 题，按 PgDn 前进到第 3 题
    fireEvent.keyDown(window, { key: 'PageUp' });
    await screen.findByText('第 2 / 3 题');
    fireEvent.keyDown(window, { key: 'PageDown' });
    await screen.findByText('第 3 / 3 题');
  });

  it('二维网格模式下方向键按题号格子位置移动（题号 2 向下到 7）', async () => {
    const gridQuestions = Array.from({ length: 10 }, (_, index) => ({
      ...SAMPLE_QUESTIONS[index % SAMPLE_QUESTIONS.length],
      id: 201 + index,
      stem: `空间题 ${index + 1}`
    }));

    postMock.mockImplementation((url: string) => url === '/api/quiz/sessions'
      ? Promise.resolve({ sessionId: '9001', questions: gridQuestions } satisfies QuizSession)
      : Promise.resolve({}));
    renderQuiz();
    await screen.findByText('AI 模型训练必须依赖标注数据。');
    fireEvent.click(screen.getByRole('button', { name: '开始练习' }));
    await screen.findByText('第 1 / 10 题');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await screen.findByText('第 2 / 10 题');
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await screen.findByText('第 7 / 10 题');
  });

  it('非当前活动页面不响应 Ctrl+G', async () => {
    renderQuiz('/practice', false);
    await startQuiz();

    fireEvent.keyDown(window, { key: 'g', ctrlKey: true });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('Ctrl+G 打开按题号跳转窗口，输入题号并按 Enter 跳转', async () => {
    renderQuiz();
    await startQuiz();
    expect(document.querySelector('.quiz-nav-hint')?.textContent).toContain('Ctrl+G 按题号跳转');
    fireEvent.keyDown(window, { key: 'g', ctrlKey: true });
    const input = await screen.findByRole('spinbutton', { name: '题号' });
    expect(document.querySelector('.quiz-nav-hint')).toBeNull();
    fireEvent.change(input, { target: { value: '3' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('第 3 / 3 题');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.querySelector('.quiz-nav-hint')?.textContent).toContain('Ctrl+G 按题号跳转');
  });

  it('判断题支持数字键 1/2 选择，Enter 未提交时提交、提交后切下一题', async () => {
    renderQuiz();
    await startQuiz();

    // 数字键 2 选择「错误」（本题正确答案）
    fireEvent.keyDown(window, { key: '2' });
    expect(screen.getByRole('button', { name: /错误/ }).className).toContain('selected');

    // Enter 提交答案
    fireEvent.keyDown(window, { key: 'Enter' });
    await screen.findByText('回答正确');
    expect(document.querySelector('.feedback')?.className).toContain('feedback-correct');
    const paletteButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.palette-item'));
    expect(paletteButtons[0].className).toContain('answered');

    // 提交后再次按 Enter 切到第 2 题
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => {
      expect(screen.getByText('第 2 / 3 题')).toBeInTheDocument();
    });
  });

  it('保留练习进度：离开页面后重返自动恢复题号与作答状态，点击重新选择后清空进度', async () => {
    const first = renderQuiz();
    await startQuiz();

    // 第 1 题答错并切到第 2 题
    fireEvent.click(screen.getByRole('button', { name: /正确/ }));
    fireEvent.click(screen.getByRole('button', { name: '提交答案' }));
    await screen.findByText('回答错误，正确答案：错误');
    fireEvent.click(screen.getAllByRole('button', { name: '下一题' })[0]);
    await screen.findByText('第 2 / 4 题');

    // 卸载并重新挂载（模拟切换页面或重启应用）
    first.unmount();
    renderQuiz();

    // 自动恢复到第 2 / 4 题，且第 1 题在题号面板中保持红色错题状态
    await screen.findByText('第 2 / 4 题');
    const restoredPalette = Array.from(document.querySelectorAll<HTMLButtonElement>('.palette-item'));
    expect(restoredPalette).toHaveLength(4);
    expect(restoredPalette[0].className).toContain('wrong');

    // 点击「重新选择」清空已保存进度
    fireEvent.click(screen.getByRole('button', { name: '重新选择' }));
    await screen.findByText('练习设置');
    expect(localStorage.getItem('drill.quiz.progress.v1')).toBeNull();
  });
});
