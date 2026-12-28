import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QuestionEditorModal } from './QuestionEditorModal';
import { put } from '../lib/api';

vi.mock('../lib/api', () => ({ put: vi.fn(), post: vi.fn() }));
vi.mock('../hooks/useRegisterPageContext', () => ({ useRegisterPageContext: vi.fn() }));

it('判断题不默认选正确，留空保存后可以补录错误', async () => {
  render(<QuestionEditorModal bankId={1} visible question={{ id: 7, bankId: 1, type: 'true_false', options: [], stem: '测试判断', answer: '' }} onClose={vi.fn()} onSaved={vi.fn()} />);
  await screen.findByText(/留空时只保存作答/);
  const save = screen.getByRole('button', { name: /确\s*定/ });
  fireEvent.click(save);
  await waitFor(() => expect(put).toHaveBeenCalledWith('/api/questions/7', expect.objectContaining({ answer: '' })));
  fireEvent.click(screen.getByPlaceholderText('暂不填写'));
  fireEvent.click(await screen.findByText('错误'));
  fireEvent.click(save);
  await waitFor(() => expect(put).toHaveBeenLastCalledWith('/api/questions/7', expect.objectContaining({ answer: 'false' })));
});
