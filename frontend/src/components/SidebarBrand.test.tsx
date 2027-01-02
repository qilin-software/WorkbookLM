import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useUiStore } from '../stores/uiStore';
import { SidebarBrand, useBrandIntro } from './SidebarBrand';

function Harness({ collapsed = false, busy = false }) {
  const intro = useBrandIntro(true, busy);
  return <SidebarBrand collapsed={collapsed} intro={intro} />;
}

const select = (selector: string) => document.querySelector<HTMLElement>(selector)!;

afterEach(() => {
  cleanup();
  useUiStore.setState({ startupAnimation: true });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('主窗口品牌动效', () => {
  it('等主进程显示窗口，先写完图标再落位，最后才显出名字', async () => {
    let show!: (value: boolean) => void;
    const firstScreenReady = vi.fn(() => new Promise<boolean>(resolve => { show = resolve; }));
    vi.stubGlobal('api', { firstScreenReady });
    const { rerender } = render(<StrictMode><Harness /></StrictMode>);
    expect(firstScreenReady).toHaveBeenCalledTimes(1);
    expect(select('.brand-intro')).toHaveClass('is-paused');
    expect(select('.brand')).toHaveClass('is-arriving');
    const ids = Array.from(document.querySelectorAll('svg [id]'), el => el.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(select('.brand-flight .brand-ink').getAttribute('fill')).toMatch(/^url\(#.+signature\)$/);
    await act(async () => show(true));
    expect(select('.brand-intro')).not.toHaveClass('is-paused');
    fireEvent.animationEnd(select('.brand-flight .curl'));
    expect(select('.brand')).toHaveClass('is-arriving');
    expect(select('.brand-name')).not.toHaveClass('is-revealing');
    fireEvent.animationEnd(select('.brand-flight'));
    expect(select('.brand-intro')).toBeNull();
    expect(select('.brand')).not.toHaveClass('is-arriving');
    expect(select('.brand-name')).toHaveClass('is-revealing');
    fireEvent.animationEnd(select('.brand-name'));
    rerender(<StrictMode><Harness busy /></StrictMode>);
    rerender(<StrictMode><Harness /></StrictMode>);
    expect(select('.brand-intro')).toBeNull();
    expect(select('.brand-name')).not.toHaveClass('is-revealing');
    expect(firstScreenReady).toHaveBeenCalledTimes(1);
  });

  it('开屏关闭时仍交接窗口，悬停从头播放一次，移开或重复进入不中断', async () => {
    vi.useFakeTimers();
    useUiStore.setState({ startupAnimation: false });
    const firstScreenReady = vi.fn(async () => true);
    vi.stubGlobal('api', { firstScreenReady });
    await act(async () => { render(<Harness />); });
    expect(firstScreenReady).toHaveBeenCalledTimes(1);
    expect(select('.brand-intro')).toBeNull();
    const mark = select('.brand-mark');
    fireEvent.mouseEnter(mark);
    const mask = select('.brand-mark mask');
    expect(mask).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(500));
    fireEvent.mouseLeave(mark);
    fireEvent.mouseEnter(mark);
    expect(select('.brand-mark mask')).toBe(mask);
    act(() => vi.advanceTimersByTime(520));
    expect(select('.brand-mark mask')).toBeNull();
    fireEvent.mouseLeave(mark);
    fireEvent.mouseEnter(mark);
    expect(select('.brand-mark mask')).toBeInTheDocument();
    expect(select('.brand-intro')).toBeNull();
  });

  it('调整窗口尺寸及折叠时重算目标，保持侧栏原有宽度', async () => {
    let left = 16;
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(128);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(left, 14, 32, 32));
    const { rerender } = render(<Harness />);
    await act(async () => {});
    const flight = select('.brand-flight');
    const x = () => flight.style.getPropertyValue('--dock-x');
    expect(x()).toBe(`${32 - window.innerWidth / 2}px`);
    expect(flight.style.getPropertyValue('--dock-scale')).toBe('0.25');
    left = 18;
    fireEvent.resize(window);
    expect(x()).toBe(`${34 - window.innerWidth / 2}px`);
    left = 12;
    rerender(<Harness collapsed />);
    expect(x()).toBe(`${28 - window.innerWidth / 2}px`);
    fireEvent.animationEnd(flight);
    expect(select('.brand-intro')).toBeNull();
    expect(select('.brand-name')).toBeNull();
    expect(select('.brand-mark svg')).toHaveAttribute('width', '32');
  });

  it('减少动态效果时不播放开场和悬停动画', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    await act(async () => { render(<Harness />); });
    expect(select('.brand-intro')).toBeNull();
    fireEvent.mouseEnter(select('.brand-mark'));
    expect(select('.brand-mark mask')).toBeNull();
  });

  it.each(['pointerdown', 'wheel', 'keydown'])('用户操作 %s 直接结束开场', async event => {
    await act(async () => { render(<Harness />); });
    expect(select('.brand-intro')).toBeInTheDocument();
    fireEvent(window, new Event(event));
    expect(select('.brand-intro')).toBeNull();
    expect(select('.brand')).not.toHaveClass('is-arriving');
  });

  it('重载或首屏交接失败时直接显示侧栏', async () => {
    const firstScreenReady = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('IPC'));
    vi.stubGlobal('api', { firstScreenReady });
    for (let i = 0; i < 2; i++) {
      await act(async () => { render(<Harness />); });
      expect(select('.brand-intro')).toBeNull();
      expect(select('.brand')).not.toHaveClass('is-arriving');
      cleanup();
    }
  });
});
