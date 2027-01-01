import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { act } from 'react';
import { SessionCurveSettingsModal } from './SessionCurveSettingsModal';
import { DEFAULT_QUIZ_CURVE_CONFIG, DEFAULT_SESSION_CURVE_CONFIG, readSessionCurveConfig, writeSessionCurveConfig } from '../lib/sessionCurve';

const LS_KEY = 'session.curveConfig';

describe('SessionCurveSettingsModal', () => {
  beforeEach(() => {
    localStorage.removeItem(LS_KEY);
    writeSessionCurveConfig({ ...DEFAULT_SESSION_CURVE_CONFIG });
  });
  afterEach(() => {
    localStorage.removeItem(LS_KEY);
    localStorage.removeItem('session.quizCurveConfig');
  });

  it('renders curve options and the default preset as active', () => {
    render(<SessionCurveSettingsModal visible onClose={vi.fn()} />);
    expect(screen.getByText('背诵记忆曲线设置')).toBeInTheDocument();
    expect(screen.getByText('循环轮数')).toBeInTheDocument();
    expect(screen.getByText('错题重复策略')).toBeInTheDocument();
    expect(screen.getByText('组末复习')).toBeInTheDocument();
    expect(screen.getByText('推荐 · 三轮循环')).toBeInTheDocument();
  });

  it('applies a preset and saves it to localStorage on 保存', async () => {
    const onSaved = vi.fn();
    const onClose = vi.fn();
    render(<SessionCurveSettingsModal visible onClose={onClose} onSaved={onSaved} />);
    fireEvent.click(screen.getByText('强化 · 五轮循环'));
    fireEvent.click(screen.getByText('保存'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(onClose).toHaveBeenCalled();
    expect(readSessionCurveConfig().loops).toBe(5);
    expect(readSessionCurveConfig().nextRoundOrder).toBe('wrongFirst');
  });

  it('reloads latest config from localStorage each time it opens', async () => {
    writeSessionCurveConfig({ ...DEFAULT_SESSION_CURVE_CONFIG, loops: 7 });
    let utils: ReturnType<typeof render> | undefined;
    act(() => {
      utils = render(<SessionCurveSettingsModal visible={false} onClose={vi.fn()} />);
    });
    writeSessionCurveConfig({ ...DEFAULT_SESSION_CURVE_CONFIG, loops: 2 });
    act(() => {
      utils!.rerender(<SessionCurveSettingsModal visible onClose={vi.fn()} />);
    });
    await waitFor(() => {
      const numberInputs = Array.from(document.querySelectorAll('input.arco-input')) as HTMLInputElement[];
      expect(numberInputs.some((input) => input.value === '2')).toBe(true);
    });
  });

  it('刷题预估跟随开关和跳过设置，恢复默认只重置刷题', () => {
    writeSessionCurveConfig({ ...DEFAULT_SESSION_CURVE_CONFIG, loops: 5 }, 'quiz');
    render(<SessionCurveSettingsModal visible scope="quiz" itemCount={120} onClose={vi.fn()} />);
    expect(screen.getByText('120 题 × 5 轮 = 600 次')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: '过关后跳过后续轮次' }));
    expect(screen.getByText(/实际次数会随重现或跳过调整/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: '启用循环刷题与错题重现' }));
    expect(screen.getByText('120 题 × 1 轮 = 120 次')).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: '循环轮数' })).toBeDisabled();
    expect(screen.queryByRole('button', { pressed: true })).toBeNull();
    fireEvent.click(screen.getByText('恢复默认'));
    expect(screen.getByRole('button', { pressed: true })).toHaveTextContent('快速过一遍');
    fireEvent.click(screen.getByText('保存'));
    expect(readSessionCurveConfig('quiz')).toEqual(DEFAULT_QUIZ_CURVE_CONFIG);
    expect(readSessionCurveConfig()).toEqual(DEFAULT_SESSION_CURVE_CONFIG);
  });
});
