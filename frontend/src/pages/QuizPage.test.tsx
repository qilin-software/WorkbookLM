import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, useLocation } from 'react-router-dom';
import { Message } from '@arco-design/web-react';
import { ApiError } from '../lib/api';
import { ImportTaskEntry, ImportTasks } from '../components/import/ImportTasks';
import { listQuizProgress, loadQuizDrafts, loadQuizProgress } from '../lib/practiceProgress';
import { defaultShortcutConfig } from '../lib/shortcuts';
import { clearViewState } from '../lib/viewState';
import { useSessionStore } from '../stores/sessionStore';
import { useUiStore } from '../stores/uiStore';
import type { Bank, Question, QuizSession, SubmitResult } from '../lib/types';

const { getMock, postMock, putMock, completeStudyMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  putMock: vi.fn(),
  completeStudyMock: vi.fn()
}));

vi.mock('../lib/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/api')>(),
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
import { PracticePage } from './PracticePage';
import { QuizPage } from './QuizPage';

const SAMPLE_BANKS: Bank[] = [
  { id: 1, name: '人工智能题库', questionCount: 3 },
  { id: 2, name: '第二题库', questionCount: 2 }
];
const OTHER_QUESTIONS: Question[] = [
  { id: 201, bankId: 2, type: 'fill', stem: '填入变量值', options: [], answer: '16' },
  { id: 202, bankId: 2, type: 'essay', stem: '写出推导过程', options: [] }
];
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
  clearViewState();
  useSessionStore.getState().setSessionId();
  vi.clearAllMocks();
  useUiStore.setState({ aiOpen: false, shortcutConfig: defaultShortcutConfig() });
  for (const type of ['success', 'info', 'warning', 'error'] as const) {
    vi.spyOn(Message, type).mockImplementation(() => () => {});
  }
  getMock.mockImplementation((url: string) => {
    if (url === '/api/banks') return Promise.resolve(SAMPLE_BANKS);
    if (url === '/api/banks/1/questions') return Promise.resolve(SAMPLE_QUESTIONS);
    if (url === '/api/banks/2/questions') return Promise.resolve(OTHER_QUESTIONS);
    return Promise.resolve([]);
  });
  let nextId = 9001;
  const byId = new Map([...SAMPLE_QUESTIONS, ...OTHER_QUESTIONS].map(q => [q.id, q]));
  postMock.mockImplementation((url: string, body: Record<string, unknown>) => {
    if (url === '/api/quiz/sessions') {
      const session: QuizSession = {
        sessionId: String(nextId++), questions: (body.questionIds as number[]).map(id => byId.get(id)!)
      };
      return Promise.resolve(session);
    }
    if (url.endsWith('/submit')) {
      const q = byId.get(Number(body.questionId))!;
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
  await screen.findByText('已选 3 / 3');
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

  it('离开页面后恢复题号与作答，跳到最后的重现题仍会检查中间漏答的题', async () => {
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
    postMock.mockClear();
    completeStudyMock.mockClear();
    renderQuiz();

    // 自动恢复到第 2 / 4 题，且第 1 题在题号面板中保持红色错题状态
    await screen.findByText('第 2 / 4 题');
    const restoredPalette = Array.from(document.querySelectorAll<HTMLButtonElement>('.palette-item'));
    expect(restoredPalette).toHaveLength(4);
    expect(restoredPalette[0].className).toContain('wrong');

    // 恢复只带原始题目清单，不带曲线追加的重现条目，也不重放已答题。
    expect(postMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /损失函数/ }));
    fireEvent.click(screen.getByRole('button', { name: '提交答案' }));
    await screen.findByText('回答正确');
    expect(postMock).toHaveBeenCalledExactlyOnceWith('/api/quiz/sessions/9001/submit', expect.objectContaining({
      questionId: 102, userAnswer: 'A', resumeQuestionIds: [101, 102, 103]
    }));
    expect(completeStudyMock).toHaveBeenCalledOnce();
    expect(restoredPalette[0]).toHaveClass('wrong');
    expect(restoredPalette[1]).toHaveClass('answered');
    expect(restoredPalette[3]).toHaveClass('repeat');

    fireEvent.click(restoredPalette[3]);
    fireEvent.click(screen.getByRole('button', { name: /错误/ }));
    fireEvent.click(screen.getByRole('button', { name: '提交答案' }));
    await screen.findByText('回答正确');
    expect(postMock.mock.calls[1][1].resumeQuestionIds).toBeUndefined();
    expect(restoredPalette[0]).toHaveClass('wrong');
    expect(restoredPalette[3]).toHaveClass('answered');

    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByText(/还有 1 题未作答/);
    fireEvent.click(screen.getByRole('button', { name: '不保留' }));
    await screen.findByText('练习设置');
    expect(listQuizProgress()).toHaveLength(0);
  });


  it('恢复失败保留进度和选择，不自动重发，手动重试仍携带原题目清单', async () => {
    const first = renderQuiz();
    await startQuiz();
    first.unmount();
    renderQuiz();
    postMock.mockClear();
    postMock.mockRejectedValueOnce(new TypeError('连接中断'));
    const option = screen.getByRole('button', { name: /错误/ });
    fireEvent.click(option);
    fireEvent.click(screen.getByRole('button', { name: '提交答案' }));
    await waitFor(() => expect(Message.error).toHaveBeenCalledWith('连接中断'));
    expect(postMock).toHaveBeenCalledOnce();
    expect(completeStudyMock).not.toHaveBeenCalled();
    expect(option).toHaveClass('selected');
    expect(screen.getByText('第 1 / 3 题')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '提交答案' }));
    await screen.findByText('回答正确');
    expect(postMock.mock.calls.map(([, body]) => body.resumeQuestionIds)).toEqual([[101, 102, 103], [101, 102, 103]]);
    expect(completeStudyMock).toHaveBeenCalledOnce();
  });

  it('页面未刷新时仅在后端明确报告练习丢失后补送一次清单，判分与学习同步各一次', async () => {
    renderQuiz();
    await startQuiz();
    postMock.mockClear();
    postMock.mockRejectedValueOnce(new ApiError('quiz_session_missing', '未找到练习', 400));
    fireEvent.click(screen.getByRole('button', { name: /正确/ }));
    fireEvent.click(screen.getByRole('button', { name: '提交答案' }));
    await screen.findByText('回答错误，正确答案：错误');
    expect(postMock).toHaveBeenCalledTimes(2);
    const [first, retry] = postMock.mock.calls;
    expect(first[1].resumeQuestionIds).toBeUndefined();
    expect(retry).toEqual([first[0], { ...first[1], resumeQuestionIds: [101, 102, 103] }]);
    expect(completeStudyMock).toHaveBeenCalledOnce();
    expect(document.querySelectorAll('.palette-item.repeat')).toHaveLength(1);
    expect(Message.error).not.toHaveBeenCalled();
  });
});

function CurrentRoute() {
  const location = useLocation();
  return <output data-testid="route">{location.pathname}{location.search}</output>;
}

function renderPractice(initialEntry = '/quiz') {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[initialEntry]}>
      <ImportTasks>
        <CurrentRoute />
        <ImportTaskEntry />
        <Link to="/quiz?bankId=1">从题库进入 A</Link>
        <Link to="/quiz?bankId=2">从题库进入 B</Link>
        <PracticePage initialTab="quiz" />
      </ImportTasks>
    </MemoryRouter>
  </QueryClientProvider>);
}

function openTasks() {
  fireEvent.click(screen.getByRole('button', { name: /^后台任务/ }));
  return within(screen.getByRole('region', { name: '后台任务' }));
}

async function resumeCard(name: RegExp) {
  const card = await openTasks().findByRole('article', { name });
  fireEvent.click(within(card).getByText(/第 \d+ \/ \d+ 题 ·/));
  expect(screen.queryByRole('region', { name: '后台任务' })).not.toBeInTheDocument();
}

async function pauseQuiz() {
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  fireEvent.click(await screen.findByRole('button', { name: '保留进度' }));
  await screen.findByText('练习设置');
}

async function startBankB() {
  fireEvent.click(screen.getByText('从题库进入 B'));
  await screen.findByText('已选 2 / 2');
  fireEvent.click(screen.getByRole('button', { name: '开始练习' }));
  await screen.findByText('第 1 / 2 题');
}

describe('刷题多轮进度与后台任务', () => {
  it('从题库切换 A、B，经后台任务和背诵标签返回，题号、错题重现与未提交答案分别保留', async () => {
    const first = renderPractice();
    await startQuiz();
    fireEvent.click(screen.getByRole('button', { name: /正确/ }));
    fireEvent.click(screen.getByRole('button', { name: '提交答案' }));
    await screen.findByText('回答错误，正确答案：错误');
    fireEvent.click(screen.getAllByRole('button', { name: '下一题' })[0]);
    fireEvent.click(screen.getByRole('button', { name: /损失函数/ }));

    await startBankB();
    fireEvent.change(screen.getByPlaceholderText('填写答案'), { target: { value: '16' } });
    await resumeCard(/人工智能题库 · 第 2 \/ 4 题/);
    await screen.findByText('第 2 / 4 题');
    expect(screen.getByRole('button', { name: /损失函数/ })).toHaveClass('selected');
    expect(screen.getByRole('button', { name: '1' })).toHaveClass('wrong');
    expect(screen.getByRole('button', { name: '4' })).toHaveClass('repeat');
    fireEvent.click(screen.getByRole('tab', { name: '背诵' }));
    await resumeCard(/第二题库 · 第 1 \/ 2 题/);
    await waitFor(() => expect(screen.getByRole('tab', { name: '刷题' })).toHaveAttribute('aria-selected', 'true'));
    expect(screen.getByPlaceholderText('填写答案')).toHaveValue('16');
    first.unmount();

    renderPractice();
    expect(await screen.findByPlaceholderText('填写答案')).toHaveValue('16');
    fireEvent.click(screen.getByRole('button', { name: '提交答案' }));
    await screen.findByText('回答正确');
    expect(postMock).toHaveBeenLastCalledWith('/api/quiz/sessions/9002/submit', expect.objectContaining({
      questionId: 201, userAnswer: '16', resumeQuestionIds: [201, 202]
    }));
    fireEvent.click(screen.getByText('从题库进入 A'));
    await screen.findByText('第 2 / 4 题');
    fireEvent.click(screen.getByRole('button', { name: '提交答案' }));
    await screen.findByText('回答正确');
    expect(postMock).toHaveBeenLastCalledWith('/api/quiz/sessions/9001/submit', expect.objectContaining({
      questionId: 102, userAnswer: 'A', resumeQuestionIds: [101, 102, 103]
    }));
    expect(completeStudyMock).toHaveBeenCalledTimes(3);
  });

  it('返回时可以取消，弹窗内不触发答题快捷键，选择不保留只清除本轮', async () => {
    renderPractice();
    await startQuiz();
    await startBankB();
    expect(screen.queryByRole('button', { name: /问 AI|新开练习|重新选[择题]/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'AI 讲解' }));
    expect(useUiStore.getState().aiOpen).toBe(true);
    expect(screen.getByRole('button', { name: '返回' }).title).toContain('返回选题');
    expect(screen.getByRole('button', { name: '重新开始' }).title).toContain('原题序');
    fireEvent.change(screen.getByPlaceholderText('填写答案'), { target: { value: '16' } });
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByText(/还有 2 题未作答/);
    fireEvent.keyDown(window, { key: 'Enter' });
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.getByPlaceholderText('填写答案')).toHaveValue('16');
    expect(postMock).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    fireEvent.click(await screen.findByRole('button', { name: '不保留' }));
    await screen.findByText('练习设置');
    expect(listQuizProgress().map(item => item.sessionId)).toEqual(['9001']);
    expect(loadQuizDrafts('9002')).toEqual({});
    await resumeCard(/人工智能题库/);
    expect(await screen.findByText('第 1 / 3 题')).toBeInTheDocument();
  });

  it('明确保留进度后刷新仍停在选题，后台续答恢复未提交的草稿', async () => {
    const first = renderPractice();
    await startQuiz();
    fireEvent.click(screen.getByRole('button', { name: /正确/ }));
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    fireEvent.click(await screen.findByRole('button', { name: '保留进度' }));
    await screen.findByText('练习设置');
    expect(loadQuizProgress()).toBeNull();
    first.unmount();
    renderPractice();
    expect(await screen.findByText('练习设置')).toBeInTheDocument();
    const panel = openTasks();
    const card = within(await panel.findByRole('article', { name: /人工智能题库 · 第 1 \/ 3 题/ }));
    expect(card.queryByText(/继续练习|结束练习/)).not.toBeInTheDocument();
    fireEvent.click(card.getByText('人工智能题库'));
    expect(await screen.findByRole('button', { name: /正确/ })).toHaveClass('selected');
    expect(screen.queryByRole('region', { name: '后台任务' })).not.toBeInTheDocument();
    expect(postMock).toHaveBeenCalledOnce();
  });

  it('已全部提交的练习返回时直接结束，不生成暂停任务', async () => {
    renderPractice('/quiz?bankId=1&questionIds=101&from=bank');
    await screen.findByText('已选 1 / 3');
    fireEvent.click(screen.getByRole('button', { name: '开始练习' }));
    await screen.findByText('第 1 / 1 题');
    fireEvent.click(screen.getByRole('button', { name: /错误/ }));
    fireEvent.click(screen.getByRole('button', { name: '提交答案' }));
    await screen.findByText('回答正确');
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByText('练习设置');
    expect(screen.queryByText('要保留本轮进度吗？')).not.toBeInTheDocument();
    expect(listQuizProgress()).toEqual([]);
    expect(openTasks().getByText('暂无后台任务')).toBeInTheDocument();
  });

  it.each(['重新开始', '保留后另开', '鼠标重开'])('答完两题后%s，选择并提交第一题不会再次重开', async (action) => {

    renderPractice('/quiz?bankId=1');
    await startQuiz();
    for (const name of [/错误/, /损失函数/]) {
      fireEvent.click(screen.getByRole('button', { name }));
      fireEvent.click(screen.getByRole('button', { name: '提交答案' }));
      await screen.findByText('回答正确');
      fireEvent.click(screen.getAllByRole('button', { name: '下一题' })[0]);
    }
    expect(screen.getByText('第 3 / 3 题')).toBeInTheDocument();

    // fireEvent.click 不会像浏览器那样把焦点留在点击的按钮上。
    const clickButton = (name: string | RegExp) => {
      const button = screen.getByRole('button', { name });
      button.focus();
      fireEvent.click(button);
    };
    const separate = action === '保留后另开';
    clickButton(separate ? '返回' : '重新开始');
    if (separate) {
      await screen.findByText('要保留本轮进度吗？');
      clickButton('保留进度');

      await screen.findByText('已选 3 / 3');
      expect(useSessionStore.getState().paused[0].sessionId).toBe('9001');
      clickButton('开始练习');
    }
    await screen.findByText('第 1 / 3 题');
    expect(screen.queryByText('回答正确')).not.toBeInTheDocument();
    if (action !== '鼠标重开') fireEvent.keyDown(document.activeElement!, { key: '2' });
    else clickButton(/错误/);
    expect(screen.getByRole('button', { name: /错误/ })).toHaveClass('selected');
    if (action !== '鼠标重开') {
      // jsdom 不模拟 Enter 未被拦截时对聚焦按钮的原生点击。
      const target = document.activeElement!;
      if (fireEvent.keyDown(target, { key: 'Enter' }) && target instanceof HTMLButtonElement) fireEvent.click(target);
    } else clickButton('提交答案');
    expect(screen.queryByText('练习设置')).not.toBeInTheDocument();
    await screen.findByText('回答正确');
    expect(postMock).toHaveBeenLastCalledWith('/api/quiz/sessions/9002/submit', expect.objectContaining({ questionId: 101, userAnswer: 'false' }));
    expect(loadQuizProgress()?.session.sessionId).toBe('9002');
    if (separate) {
      await resumeCard(/人工智能题库 · 第 3 \/ 3 题/);
      expect(await screen.findByText('第 3 / 3 题')).toBeInTheDocument();
      expect(loadQuizProgress()?.session.sessionId).toBe('9001');
    } else {
      expect(loadQuizProgress({ sessionId: '9001' })).toBeNull();
      expect(openTasks().getByText('暂无后台任务')).toBeInTheDocument();
    }
  });

  it('连续重开沿用手选顺序，移除旧轮草稿与错题重现，保留其他题库进度', async () => {
    renderPractice('/quiz?bankId=1&questionIds=102,101&from=bank');
    await screen.findByText('已选 2 / 3');
    fireEvent.click(screen.getByRole('button', { name: '开始练习' }));
    await screen.findByText('第 1 / 2 题');
    fireEvent.click(screen.getByRole('button', { name: /学习率/ }));
    fireEvent.click(screen.getByRole('button', { name: '提交答案' }));
    await screen.findByText(/回答错误，正确答案/);
    fireEvent.click(screen.getAllByRole('button', { name: '下一题' })[0]);
    fireEvent.click(screen.getByRole('button', { name: /错误/ }));
    expect(Object.keys(loadQuizDrafts('9001'))).toHaveLength(1);
    await startBankB();
    fireEvent.change(screen.getByPlaceholderText('填写答案'), { target: { value: '16' } });
    await resumeCard(/人工智能题库 · 第 2 \/ 3 题/);
    for (const id of ['9003', '9004']) {
      fireEvent.click(screen.getByRole('button', { name: '重新开始' }));
      await waitFor(() => expect(loadQuizProgress()?.session.sessionId).toBe(id));
      expect(screen.getByText('第 1 / 2 题')).toBeInTheDocument();
      expect(screen.getByText(SAMPLE_QUESTIONS[1].stem)).toBeInTheDocument();
      expect(postMock).toHaveBeenLastCalledWith('/api/quiz/sessions', { bankId: 1, questionIds: [102, 101], shuffle: false, limit: 2 });
      expect(listQuizProgress().map(item => item.sessionId)).toEqual([id, '9002']);
      expect(document.querySelector('.palette-item.wrong, .palette-item.repeat, .quiz-option.selected')).toBeNull();
      expect(useSessionStore.getState().paused.map(item => item.sessionId)).toEqual(['9002']);
    }
    expect(loadQuizDrafts('9001')).toEqual({});
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    fireEvent.click(await screen.findByRole('button', { name: '保留进度' }));
    await screen.findByText('练习设置');

    await resumeCard(/第二题库 · 第 1 \/ 2 题/);
    expect(await screen.findByPlaceholderText('填写答案')).toHaveValue('16');
    expect(openTasks().getByText('人工智能题库')).toBeInTheDocument();
  });

  it('重开请求失败时仍可从原位置提交，保留当前草稿', async () => {
    renderPractice();
    await startQuiz();
    fireEvent.click(screen.getByRole('button', { name: '下一题' }));
    fireEvent.click(screen.getByRole('button', { name: /损失函数/ }));
    postMock.mockRejectedValueOnce(new TypeError('连接中断'));
    fireEvent.click(screen.getByRole('button', { name: '重新开始' }));
    await waitFor(() => expect(Message.error).toHaveBeenCalledWith('连接中断'));
    expect(screen.getByText('第 2 / 3 题')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /损失函数/ })).toHaveClass('selected');
    expect(Object.keys(loadQuizDrafts('9001'))).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '提交答案' }));
    await screen.findByText('回答正确');
    expect(postMock).toHaveBeenLastCalledWith('/api/quiz/sessions/9001/submit', expect.objectContaining({ questionId: 102 }));
  });

  it.each([false, true])('慢速判分不会落到另一题库，也不会重复提交，结果返回前切回原题库 %s', async (returnEarly) => {
    renderPractice();
    await startQuiz();
    let finish!: (result: SubmitResult) => void;
    postMock.mockReturnValueOnce(new Promise<SubmitResult>(resolve => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: /正确/ }));
    fireEvent.click(screen.getByRole('button', { name: '提交答案' }));
    await startBankB();
    if (returnEarly) {
      await resumeCard(/人工智能题库/);
      expect(screen.getByRole('button', { name: /正确/ })).toBeDisabled();
      fireEvent.keyDown(window, { key: 'Enter' });
    }
    await act(async () => finish({ isCorrect: false, correctAnswer: 'false' }));
    if (!returnEarly) {
      expect(loadQuizProgress()?.session.sessionId).toBe('9002');
      expect(screen.getByText('第 1 / 2 题')).toBeInTheDocument();
      await resumeCard(/人工智能题库 · 第 1 \/ 4 题/);
    }
    expect(await screen.findByText('回答错误，正确答案：错误')).toBeInTheDocument();
    expect(document.querySelectorAll('.palette-item.repeat')).toHaveLength(1);
    expect(completeStudyMock).toHaveBeenCalledOnce();
    expect(postMock.mock.calls.filter(([url]) => url.endsWith('/submit'))).toHaveLength(1);
    expect(loadQuizProgress({ bankId: 2 })?.answerStates).toEqual({});
  });

  it('点垃圾桶只确认删除，取消后不切换练习，删除后隐藏页不会恢复进度或草稿', async () => {
    renderPractice();
    await startQuiz();
    fireEvent.click(screen.getByRole('button', { name: /正确/ }));
    expect(Object.values(loadQuizDrafts('9001'))).toEqual([{ selected: ['true'], textAnswer: '' }]);
    fireEvent.click(screen.getByRole('tab', { name: '背诵' }));
    fireEvent.click(openTasks().getByRole('button', { name: /删除.*练习进度/ }));
    await screen.findByText('删除练习进度？');
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByText('删除练习进度？')).not.toBeInTheDocument());
    expect(screen.getByRole('tab', { name: '背诵' })).toHaveAttribute('aria-selected', 'true');
    expect(listQuizProgress()).toHaveLength(1);
    expect(Object.keys(loadQuizDrafts('9001'))).toHaveLength(1);
    fireEvent.click(openTasks().getByRole('button', { name: /删除.*练习进度/ }));
    fireEvent.click(await screen.findByRole('button', { name: '删除进度' }));
    await waitFor(() => expect(listQuizProgress()).toHaveLength(0));
    fireEvent.click(screen.getByRole('tab', { name: '刷题' }));
    expect(await screen.findByText('练习设置')).toBeInTheDocument();
    expect(loadQuizDrafts('9001')).toEqual({});
    expect(listQuizProgress()).toHaveLength(0);
  });

  it('多选时点击卡片只切换勾选，批量删除只清选中的同库轮次，保留当前轮和其他草稿', async () => {
    renderPractice();
    for (const number of ['1', '2', '3']) {
      await startQuiz();
      fireEvent.click(screen.getByRole('button', { name: number }));
      fireEvent.keyDown(window, { key: '1' });
      await pauseQuiz();
    }
    await startBankB();
    fireEvent.change(screen.getByPlaceholderText('填写答案'), { target: { value: '16' } });
    const panel = openTasks();
    fireEvent.click(panel.getByRole('button', { name: '多选' }));
    const remove = panel.getByRole('button', { name: '删除所选进度' });
    expect(remove).toBeDisabled();
    fireEvent.click(panel.getByText(/第 1 \/ 3 题/));
    fireEvent.click(panel.getByRole('checkbox', { name: /第 3 \/ 3 题/ }));
    expect(panel.getByText('已选 2 轮')).toBeInTheDocument();
    expect(panel.getByRole('checkbox', { name: /第 1 \/ 3 题/ })).toBeChecked();
    expect(panel.getByRole('checkbox', { name: /第 2 \/ 3 题/ })).not.toBeChecked();
    expect(loadQuizProgress()?.session.sessionId).toBe('9004');
    fireEvent.click(remove);
    await screen.findByText(/选中的 2 轮练习/);
    expect(listQuizProgress()).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: '删除进度' }));
    await waitFor(() => expect(listQuizProgress().map(entry => entry.sessionId)).toEqual(['9004', '9002']));
    expect(loadQuizDrafts('9001')).toEqual({});
    expect(loadQuizDrafts('9003')).toEqual({});
    expect(screen.getByPlaceholderText('填写答案')).toHaveValue('16');
    await resumeCard(/人工智能题库 · 第 2 \/ 3 题/);
    expect(screen.getByRole('button', { name: /损失函数/ })).toHaveClass('selected');
    expect(postMock).toHaveBeenCalledTimes(4);
  });

  it('全选删除所有暂停轮次后，后台清空，前台的草稿仍能在原轮提交', async () => {
    renderPractice();
    for (let i = 0; i < 2; i++) {
      await startQuiz();
      fireEvent.click(screen.getByRole('button', { name: /正确/ }));
      await pauseQuiz();
    }
    await startBankB();
    fireEvent.change(screen.getByPlaceholderText('填写答案'), { target: { value: '16' } });
    const panel = openTasks();
    fireEvent.click(panel.getByRole('button', { name: '多选' }));
    fireEvent.click(panel.getByRole('checkbox', { name: '全选' }));
    expect(panel.getByText('已选 2 轮')).toBeInTheDocument();
    fireEvent.click(panel.getByRole('button', { name: '删除所选进度' }));
    fireEvent.click(await screen.findByRole('button', { name: '删除进度' }));
    expect(screen.getByRole('button', { name: '后台任务' })).toBeInTheDocument();
    expect(openTasks().getByText('暂无后台任务')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '收起后台任务' }));
    expect(listQuizProgress().map(entry => entry.sessionId)).toEqual(['9003']);
    expect(loadQuizDrafts('9001')).toEqual({});
    expect(loadQuizDrafts('9002')).toEqual({});
    fireEvent.click(screen.getByRole('button', { name: '提交答案' }));
    await screen.findByText('回答正确');
    expect(postMock).toHaveBeenLastCalledWith('/api/quiz/sessions/9003/submit', expect.objectContaining({ userAnswer: '16' }));
  });

  it('全选可以撤销和取消，确认时跳过判分中的练习，保留前台及迟到的判分结果', async () => {
    renderPractice();
    await startQuiz();
    await pauseQuiz();
    await startQuiz();
    let finish!: (result: SubmitResult) => void;
    postMock.mockReturnValueOnce(new Promise<SubmitResult>(resolve => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: /错误/ }));
    fireEvent.click(screen.getByRole('button', { name: '提交答案' }));
    await startBankB();
    const panel = openTasks();
    expect(within(panel.getByText('判分中').closest('article')!).getByRole('button', { name: /删除/ })).toBeDisabled();
    fireEvent.click(panel.getByRole('button', { name: '多选' }));
    const all = panel.getByRole('checkbox', { name: '全选' });
    expect(panel.getByRole('checkbox', { name: /判分中/ })).toBeDisabled();
    fireEvent.click(all);
    expect(panel.getByText('已选 1 轮')).toBeInTheDocument();
    fireEvent.click(all);
    expect(panel.getByRole('button', { name: '删除所选进度' })).toBeDisabled();
    fireEvent.click(panel.getByRole('button', { name: '取消' }));
    fireEvent.click(panel.getByRole('button', { name: '多选' }));
    fireEvent.click(panel.getByRole('checkbox', { name: '全选' }));
    fireEvent.click(panel.getByRole('button', { name: '删除所选进度' }));
    fireEvent.click(await screen.findByRole('button', { name: '删除进度' }));
    await act(async () => finish({ isCorrect: true, correctAnswer: 'false' }));
    expect(listQuizProgress().map(entry => entry.sessionId)).toEqual(['9003', '9002']);
    expect(loadQuizProgress()?.session.sessionId).toBe('9003');
    fireEvent.click(openTasks().getByTitle('点击继续练习'));
    expect(await screen.findByText('回答正确')).toBeInTheDocument();
    expect(completeStudyMock).toHaveBeenCalledOnce();
  });

  it('手选后重新编排，刷新仍回到最终题序且不创建重复练习', async () => {
    const first = renderPractice('/quiz?bankId=1&questionIds=101,102&from=bank');
    await screen.findByText('已选 2 / 3');
    fireEvent.click(screen.getAllByRole('button', { name: '下移' })[0]);
    fireEvent.click(screen.getByRole('button', { name: '开始练习' }));
    await screen.findByText('第 1 / 2 题');
    expect(screen.getByText(SAMPLE_QUESTIONS[1].stem)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('route')).toHaveTextContent(/^\/quiz$/));
    const route = screen.getByTestId('route').textContent!;
    first.unmount();
    renderPractice(route);
    expect(await screen.findByText('第 1 / 2 题')).toBeInTheDocument();
    expect(screen.getByText(SAMPLE_QUESTIONS[1].stem)).toBeInTheDocument();
    expect(postMock).toHaveBeenCalledOnce();
  });

  it('手选题目按顺序续答，错题、计划和队列入口不读写常规进度', async () => {
    const path = '/quiz?bankId=1&questionIds=102,101&from=bank';
    const first = renderQuiz(path);
    await screen.findByText('已选题目：2 题（可继续调整）');
    fireEvent.click(screen.getByRole('button', { name: '开始练习' }));
    await screen.findByText('第 1 / 2 题');
    fireEvent.click(screen.getByRole('button', { name: '下一题' }));
    first.unmount();
    for (const route of [
      '/quiz?bankId=1&questionIds=101,102&from=bank',
      '/quiz?questionIds=102,101',
      '/quiz?questionIds=102,101&planItemId=42',
      '/quiz?questionIds=102,101&fromQueue=1&dayQueue=1&autoStart=1'
    ]) {
      const other = renderQuiz(route);
      if (route.includes('autoStart')) await screen.findByText('第 1 / 2 题');
      else expect(screen.getByText('练习设置')).toBeInTheDocument();
      other.unmount();
    }
    expect(listQuizProgress()).toHaveLength(1);
    renderQuiz(path);
    expect(await screen.findByText('第 2 / 2 题')).toBeInTheDocument();
    expect(screen.getByText('AI 模型训练必须依赖标注数据。')).toBeInTheDocument();
  });
});
