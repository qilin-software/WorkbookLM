import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { transferableAbortController } from 'node:util';
import { App } from './App';
import { useUiStore } from './stores/uiStore';

const { routers } = vi.hoisted(() => ({ routers: [] as Array<{ dispose: () => void }> }));
vi.mock('react-router-dom', async importOriginal => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, createHashRouter: (...args: Parameters<typeof actual.createHashRouter>) => {
    const router = actual.createHashRouter(...args);
    routers.push(router);
    return router;
  } };
});

vi.mock('./pages/NotebookPage', () => ({ NotebookPage: () => <div>notebooks</div> }));
vi.mock('./pages/BankPage', () => ({ BankPage: () => <div>banks</div> }));
vi.mock('./pages/WrongPage', () => ({ WrongPage: () => <div>wrong</div> }));
vi.mock('./pages/KnowledgePointPage', () => ({ KnowledgePointPage: () => <div>knowledge</div> }));
vi.mock('./pages/PracticePage', () => ({ PracticePage: () => <div>practice</div> }));
vi.mock('./pages/SettingsPage', async () => {
  const { useRegisterPageContext } = await import('./hooks/useRegisterPageContext');
  return { SettingsPage: () => {
    useRegisterPageContext({ kind: 'settings', title: '设置 · 关于', route: '/settings?tab=about', markdown: '当前版本 v0.8.1' });
    return <main>settings content</main>;
  } };
});
vi.mock('./pages/CalendarPage', async () => {
  const { useRegisterPageContext } = await import('./hooks/useRegisterPageContext');
  return { CalendarPage: () => {
    useRegisterPageContext({ kind: 'calendar', title: '日历 · 2026-11-14', route: '/calendar?date=2026-11-14', markdown: '周末学习计划' });
    return <main>calendar content</main>;
  } };
});
vi.mock('./hooks/useAssistantBridge', () => ({ useAssistantBridge: () => ({ running: 0, pending: 0 }) }));
vi.mock('./hooks/useGlobalShortcuts', () => ({ useGlobalShortcuts: () => {} }));
vi.mock('./components/app-update/UpdateEntry', () => ({ UpdateEntry: () => null, UpdateStartupView: () => <div>starting</div> }));

beforeEach(() => {
  // 数据路由使用 Node 的 Request；让取消信号来自同一实现，避免 jsdom 的跨域类型不匹配。
  vi.stubGlobal('AbortController', class {
    private readonly delegate = transferableAbortController();
    get signal() { return this.delegate.signal; }
    abort(reason?: unknown) { this.delegate.abort(reason); }
  });
  useUiStore.getState().clearPageContext();
});
afterEach(() => {
  cleanup();
  for (const router of routers.splice(0)) router.dispose();
  vi.unstubAllGlobals();
});

describe('首屏交接', () => {
  function start() {
    const firstScreenReady = vi.fn(async () => true);
    let onState!: (state: { startupBusy: boolean; checking?: boolean }) => void;
    vi.stubGlobal('api', {
      firstScreenReady,
      config: { get: async () => ({}), set: async () => {} },
      update: {
        onState: (listener: typeof onState) => { onState = listener; return () => {}; },
        getState: () => new Promise(() => {})
      }
    });
    window.location.hash = '#/';
    render(<App />);
    return { firstScreenReady, emit: (state: Parameters<typeof onState>[0]) => act(() => onState(state)) };
  }

  it('等待准备结束并跳转到业务页后才通知主进程', async () => {
    const { firstScreenReady, emit } = start();
    emit({ startupBusy: true });
    expect(screen.getByText('starting')).toBeInTheDocument();
    expect(firstScreenReady).not.toHaveBeenCalled();
    emit({ startupBusy: false });
    await waitFor(() => expect(firstScreenReady).toHaveBeenCalledTimes(1));
    expect(window.location.hash).not.toBe('#/');
    expect(screen.queryByText('starting')).toBeNull();
  });

  it('启动更新先行显示，进入业务页才播放开场，交接只通知一次', async () => {
    const { firstScreenReady, emit } = start();
    expect(firstScreenReady).not.toHaveBeenCalled();
    emit({ startupBusy: true, checking: true });
    expect(firstScreenReady).toHaveBeenCalledTimes(1);
    expect(screen.getByText('starting')).toBeInTheDocument();
    expect(document.querySelector('.brand-intro')).toBeNull();
    emit({ startupBusy: false });
    await waitFor(() => expect(document.querySelector('.brand-intro:not(.is-paused)')).toBeInTheDocument());
    expect(firstScreenReady).toHaveBeenCalledTimes(1);
  });
});

describe('主窗口页面登记', () => {
  it.each(['/settings', '/calendar'])('%s 首次打开时，外壳不会清空已登记的页面', async route => {
    window.location.hash = '#' + route;
    render(<App />);
    await waitFor(() => expect(useUiStore.getState().pageContext.kind).toBe(route.slice(1)));
    expect(useUiStore.getState().pageContext.markdown).not.toBe('');
  });

  it('设置与日历连续切换时始终保留新页面快照', async () => {
    window.location.hash = '#/settings';
    render(<App />);
    await waitFor(() => expect(useUiStore.getState().pageContext.kind).toBe('settings'));
    fireEvent.click(screen.getByRole('menuitem', { name: '日历' }));
    await waitFor(() => expect(useUiStore.getState().pageContext.markdown).toBe('周末学习计划'));
    fireEvent.click(screen.getByRole('menuitem', { name: '设置' }));
    await waitFor(() => expect(useUiStore.getState().pageContext.markdown).toBe('当前版本 v0.8.1'));
  });
});
