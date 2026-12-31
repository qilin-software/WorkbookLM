import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QuestionEditorModal } from './QuestionEditorModal';
import { post, put } from '../lib/api';

vi.mock('../lib/api', () => ({ put: vi.fn(), post: vi.fn(), ApiError: class extends Error {} }));
vi.mock('../hooks/useRegisterPageContext', () => ({ useRegisterPageContext: vi.fn() }));

beforeEach(() => { vi.clearAllMocks(); });

it('判断题不默认选正确，留空时可以修改题干，之后可以补录错误', async () => {
  render(<QuestionEditorModal bankId={1} question={{ id: 7, bankId: 1, type: 'true_false', options: [], stem: '测试判断', answer: '' }} onClose={vi.fn()} onSaved={vi.fn()} />);
  await screen.findByText(/留空时只保存作答/);
  const save = screen.getByRole('button', { name: '保存' });
  fireEvent.change(screen.getByLabelText('题干'), { target: { value: '补全判断题干' } });
  fireEvent.click(save);
  await waitFor(() => expect(put).toHaveBeenCalledWith('/api/questions/7', { stem: '补全判断题干' }));
  fireEvent.click(screen.getByPlaceholderText('暂不填写'));
  fireEvent.click(await screen.findByText('错误'));
  fireEvent.click(save);
  await waitFor(() => expect(put).toHaveBeenLastCalledWith('/api/questions/7', expect.objectContaining({ answer: 'false' })));
});

it('选项独立编辑，保存失败保留草稿，重试可以清空旧标题和答案', async () => {
  const question = {
    id: 13, bankId: 4, type: 'multiple' as const, title: '原题', stem: '原题干', answer: 'AA,BB',
    options: [{ key: 'AA', text: '首行\nB. 这是内容' }, { key: 'BB', text: '第二项' }]
  };
  const onSaved = vi.fn();
  const onClose = vi.fn();
  vi.mocked(put).mockRejectedValueOnce(new Error('暂时无法保存')).mockResolvedValueOnce({});
  render(<QuestionEditorModal bankId={4} question={question} onClose={onClose} onSaved={onSaved} />);
  fireEvent.change(screen.getByLabelText('标题'), { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('标准答案'), { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('选项 2 内容'), { target: { value: '选项修正\n第二行' } });
  const save = screen.getByRole('button', { name: '保存' });
  fireEvent.click(save);
  expect(await screen.findByText('暂时无法保存')).toBeVisible();
  expect(onSaved).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByLabelText('选项 2 内容')).toHaveValue('选项修正\n第二行');
  fireEvent.click(save);
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(put).toHaveBeenLastCalledWith('/api/questions/13', expect.objectContaining({
    title: null, answer: '', options: [question.options[0], { key: 'BB', text: '选项修正\n第二行' }]
  }));
  expect(question.options[1].text).toBe('第二项');
});

it('把导入的单选改为填空时移除选项，并允许清空原答案', async () => {
  const question = {
    id: 15, bankId: 4, type: 'single' as const, title: '原题', stem: '写出 3 的平方', answer: 'A',
    options: [{ key: 'A', text: '9' }, { key: 'B', text: '6' }]
  };
  render(<QuestionEditorModal bankId={4} question={question} onClose={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.click(screen.getByText('单选题'));
  fireEvent.click(await screen.findByText('填空题'));
  expect(screen.queryByLabelText('选项 1 内容')).toBeNull();
  fireEvent.change(screen.getByLabelText('标准答案'), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(put).toHaveBeenCalledWith('/api/questions/15', { type: 'fill', options: [], answer: '' }));
});

it('新建题保留独立标题，新增和移除选项不改变其余编号', async () => {
  render(<QuestionEditorModal bankId={8} onClose={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('标题'), { target: { value: ' 加法 ' } });
  fireEvent.change(screen.getByLabelText('题干'), { target: { value: '2 + 3 = ?' } });
  fireEvent.click(screen.getByRole('button', { name: '添加选项' }));
  fireEvent.click(screen.getByRole('button', { name: '移除选项 2' }));
  fireEvent.change(screen.getByLabelText('选项 1 内容'), { target: { value: '4' } });
  fireEvent.change(screen.getByLabelText('选项 2 内容'), { target: { value: '5' } });
  fireEvent.change(screen.getByLabelText('标准答案'), { target: { value: 'c' } });
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(post).toHaveBeenCalledWith('/api/banks/8/questions', expect.objectContaining({
    title: '加法', stem: '2 + 3 = ?', answer: 'C', options: [{ key: 'A', text: '4' }, { key: 'C', text: '5' }]
  })));
});

it('空白选项支持分行粘贴，已有选项只更新当前输入框', async () => {
  render(<QuestionEditorModal bankId={8} onClose={vi.fn()} onSaved={vi.fn()} />);
  const first = screen.getByLabelText('选项 1 内容');
  const paste = () => fireEvent.paste(first, { clipboardData: { getData: () => 'A. 甲\r\nB. 乙\r\nC. 丙' } });
  expect(paste()).toBe(false);
  expect(first).toHaveValue('甲');
  expect(screen.getByLabelText('选项 3 内容')).toHaveValue('丙');
  fireEvent.change(first, { target: { value: '原文' } });
  expect(paste()).toBe(true);
  expect(first).toHaveValue('原文');
});
