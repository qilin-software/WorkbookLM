import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PRODUCT_NAME } from '../lib/brand';
import { useUiStore } from '../stores/uiStore';
import { BrandMark } from './BrandMark';
import './SidebarBrand.css';

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)');
type Stage = 'waiting' | 'playing' | 'name' | 'idle';

/** 首屏交接独立于动画开关。即使 StrictMode 重放 effect，也只申请一次交接。 */
export function useBrandIntro(firstScreenReady: boolean, startupBusy: boolean) {
  const requested = useRef(false);
  const [stage, setStage] = useState<Stage>(() =>
    useUiStore.getState().startupAnimation && !reducedMotion()?.matches ? 'waiting' : 'idle'
  );
  const finish = useCallback(() => setStage('idle'), []);
  const arrive = useCallback(() => setStage('name'), []);

  useEffect(() => {
    if (!firstScreenReady || requested.current) return;
    requested.current = true;
    const shown = window.api?.firstScreenReady?.() ?? Promise.resolve(true);
    void shown.then(first => {
      setStage(current => first && current === 'waiting' ? 'playing' : 'idle');
    }, finish);
  }, [firstScreenReady, finish]);

  // 检查更新时先交接窗口，等业务页挂载再播放。用户开始操作时立即让出界面。
  const ready = firstScreenReady && !startupBusy;
  useEffect(() => {
    if (!ready || stage === 'idle') return;
    const motion = reducedMotion();
    if (motion?.matches) { finish(); return; }
    motion?.addEventListener?.('change', finish);
    window.addEventListener('pointerdown', finish, true);
    window.addEventListener('keydown', finish, true);
    window.addEventListener('wheel', finish, true);
    // 即使样式未加载或动画被系统中止，侧栏也能恢复。
    const fallback = window.setTimeout(finish, stage === 'waiting' ? 10_000 : 2400);
    return () => {
      motion?.removeEventListener?.('change', finish);
      window.removeEventListener('pointerdown', finish, true);
      window.removeEventListener('keydown', finish, true);
      window.removeEventListener('wheel', finish, true);
      window.clearTimeout(fallback);
    };
  }, [ready, stage, finish]);

  return { stage, ready, finish, arrive };
}

interface SidebarBrandProps {
  collapsed: boolean;
  intro: ReturnType<typeof useBrandIntro>;
}

export function SidebarBrand({ collapsed, intro }: SidebarBrandProps): JSX.Element {
  const { stage, ready, finish, arrive } = intro;
  const mark = useRef<HTMLDivElement>(null);
  const flight = useRef<HTMLDivElement>(null);
  const [replaying, setReplaying] = useState(false);
  const flying = stage === 'waiting' || stage === 'playing';

  useLayoutEffect(() => {
    if (!ready || !flying) return;
    const position = () => {
      const target = mark.current?.getBoundingClientRect();
      const icon = flight.current;
      if (!target || !icon?.offsetWidth) return;
      icon.style.setProperty('--dock-x', `${target.left + target.width / 2 - window.innerWidth / 2}px`);
      icon.style.setProperty('--dock-y', `${target.top + target.height / 2 - window.innerHeight / 2}px`);
      icon.style.setProperty('--dock-scale', String(target.width / icon.offsetWidth));
    };
    position();
    window.addEventListener('resize', position);
    return () => window.removeEventListener('resize', position);
  }, [ready, flying, collapsed]);

  useEffect(() => {
    if (stage === 'name' && collapsed) finish();
  }, [stage, collapsed, finish]);

  useEffect(() => {
    if (!replaying) return;
    const timer = window.setTimeout(() => setReplaying(false), 1020);
    return () => window.clearTimeout(timer);
  }, [replaying]);

  return (
    <div className={`brand${flying ? ' is-arriving' : ''}`}>
      <div className="brand-mark" ref={mark} onMouseEnter={() => {
        if (stage === 'idle' && !reducedMotion()?.matches) setReplaying(true);
      }}>
        <BrandMark size={32} drawing={replaying} />
      </div>
      {!collapsed && (
        <span className={`brand-name${stage === 'name' ? ' is-revealing' : ''}`} onAnimationEnd={finish}>
          {PRODUCT_NAME}
        </span>
      )}
      {ready && flying && createPortal(
        <div aria-hidden="true" className={`brand-intro${stage === 'waiting' ? ' is-paused' : ''}`}>
          <div className="brand-focus" />
          <div className="brand-flight" ref={flight} onAnimationEnd={event => {
            if (event.target === event.currentTarget) arrive();
          }}>
            <BrandMark size={160} drawing />
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
