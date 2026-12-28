import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QuestionNumberJumpDialog } from './QuestionNumberJumpDialog';

describe('QuestionNumberJumpDialog', () => {
  it('focuses the number input whenever the hidden dialog is opened', async () => {
    const props = { maxQuestionNumber: 20, onJump: vi.fn(), onClose: vi.fn() };
    const view = render(<QuestionNumberJumpDialog {...props} visible={false} />);
    view.rerender(<QuestionNumberJumpDialog {...props} visible />);
    const input = await screen.findByRole('spinbutton', { name: '题号' });
    await waitFor(() => expect(input).toHaveFocus());
  });

  it('jumps to the entered palette number on Enter and closes', () => {
    const onJump = vi.fn();
    const onClose = vi.fn();
    render(<QuestionNumberJumpDialog visible maxQuestionNumber={20} onJump={onJump} onClose={onClose} />);
    const input = screen.getByRole('spinbutton', { name: '题号' });
    fireEvent.change(input, { target: { value: '7' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onJump).toHaveBeenCalledWith(6);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps the dialog open and reports invalid or out-of-range numbers', () => {
    const onJump = vi.fn();
    const onClose = vi.fn();
    render(<QuestionNumberJumpDialog visible maxQuestionNumber={3} onJump={onJump} onClose={onClose} />);
    const input = screen.getByRole('spinbutton', { name: '题号' });
    fireEvent.change(input, { target: { value: '4' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onJump).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText('请输入 1 到 3 之间的题号')).toBeInTheDocument();
  });
});
