import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@arco-design/web-react';
import { ListChecks, Loader2, X } from 'lucide-react';
import { useSessionStore } from '../../stores/sessionStore';
import { PausedQuizzes } from '../PausedQuizzes';
import { ImportPreviewModal, type ImportPreviewProps } from './ImportPreviewModal';
import { confirmCancel, ImportProgress, type TaskSnapshot } from './ImportProgress';

type Request = Omit<ImportPreviewProps, 'close' | 'background' | 'minimize' | 'report'>;
type Task = Request & { id: number; snapshot?: TaskSnapshot; report: (snapshot: TaskSnapshot) => void };
const StartImport = createContext<((request: Request) => void) | null>(null);
export const useStartImport = () => useContext(StartImport);
const Background = createContext<{
  tasks: Task[];
  restore: (id: number) => void;
  close: (id: number) => void;
} | null>(null);

/** Each mounted preview owns its polling and selections, independently of the route and task panel. */
export function ImportTasks({ children }: { children: ReactNode }) {
  const nextId = useRef(1);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [active, setActive] = useState<number>();
  function open(request: Request) {
    const id = nextId.current++;
    const report = (snapshot: TaskSnapshot) => setTasks(previous => previous.map(task =>
      task.id === id ? { ...task, snapshot } : task));
    setTasks(previous => [...previous, { ...request, id, report }]);
    setActive(id);
  }
  function close(id: number) {
    setTasks(previous => previous.filter(task => task.id !== id));
    setActive(current => current === id ? undefined : current);
  }
  const background = tasks.filter(task => task.id !== active && task.snapshot);
  return <StartImport.Provider value={open}>
    <Background.Provider value={{ tasks: background, restore: setActive, close }}>{children}</Background.Provider>
    {tasks.map(({ id, snapshot, ...task }) => <ImportPreviewModal key={id} {...task} close={() => close(id)}
      background={active !== id} minimize={() => setActive(undefined)} />)}
  </StartImport.Provider>;
}

export function ImportTaskEntry() {
  const context = useContext(Background);
  const quizzes = useSessionStore(state => state.paused);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    function outside(event: MouseEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    function key(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', key, true);
    };
  }, [open]);
  if (!context) return null;
  const { tasks, restore, close } = context;
  const running = tasks.some(task => task.snapshot?.state === 'running');
  const tone = tasks.some(task => task.snapshot?.state === 'error') ? 'error' : running ? 'running' : tasks.length ? 'ready' : 'paused';
  const count = tasks.length + quizzes.length;
  const status = tasks.length ? `，${tone === 'error' ? '需要处理' : running ? '解析中' : '待确认'}` : '';
  const label = count ? `后台任务，${count} 项${status}${quizzes.length ? `，${quizzes.length} 轮练习可继续` : ''}` : '后台任务';
  return <div className="import-center" ref={root}>
    <button type="button" ref={trigger} className="import-trigger" aria-label={label} title={label}
      aria-expanded={open} onClick={() => setOpen(!open)}>
      {running ? <Loader2 size={16} className="import-spinner" /> : <ListChecks size={16} />}
      <span className="import-trigger-label">后台任务</span>
      {!!count && <span className="import-count" data-state={tone}>{count}</span>}
    </button>
    {open && <section className="import-panel" aria-label="后台任务">
      <div className="import-panel-head"><strong>后台任务</strong>
        <Button size="mini" type="text" aria-label="收起后台任务" icon={<X size={15} />} onClick={() => setOpen(false)} />
      </div>
      {!count && <div className="import-empty">暂无后台任务</div>}
      {tasks.map(({ id, file, bank, format, snapshot }) => {
        if (!snapshot) return null;
        const { state, preview, failure } = snapshot;
        const ready = preview?.status === 'ready';
        const items = preview?.items ?? [];
        const duplicates = items.filter(item => item.duplicate).length;
        const missing = items.filter(item => item.missingAnswer).length;
        return <article key={id} className="import-card" aria-label={file.name}>
          <div className="import-card-title"><strong title={file.name}>{file.name}</strong>
            <span data-state={state}>{state === 'running' ? '解析中' : state === 'ready' ? '待确认' : '需要处理'}</span>
          </div>
          <div>题库：{bank.name} · {format === 'knowledge' ? '知识点' : '题目'}</div>
          {state === 'running' && preview && <><div>{preview.message}</div><ImportProgress preview={preview} /></>}
          {ready && <div>识别 {items.length} 条 · 重复 {duplicates} 条{missing > 0 && ` · 无原答案 ${missing} 条`}</div>}
          {state === 'error' && <div className="import-problem">{failure || preview?.errors?.[0] || preview?.message}</div>}
          <div className="import-card-actions">
            <Button size="small" onClick={() => { setOpen(false); confirmCancel(file.name, () => close(id)); }}>取消任务</Button>
            <Button size="small" type="primary" onClick={() => { setOpen(false); restore(id); }}>
              {ready && items.length ? '核对并导入' : '查看详情'}
            </Button>
          </div>
        </article>;
      })}
      {!!quizzes.length && <PausedQuizzes entries={quizzes} onClose={() => setOpen(false)} />}
    </section>}
  </div>;
}
