import { useState } from 'react';
import { Button, Checkbox, Message, Modal } from '@arco-design/web-react';
import { useQuery } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { get } from '../lib/api';
import { activateQuizProgress, memorizeProgress, type QuizProgressEntry } from '../lib/practiceProgress';
import type { Bank } from '../lib/types';
import { useSessionStore } from '../stores/sessionStore';

/** 暂停的练习只展示本地进度，不占用运行中任务，也不参与退出确认。 */
export function PausedQuizzes({ entries, onClose }: { entries: QuizProgressEntry[]; onClose: () => void }) {
  const navigate = useNavigate();
  const discard = useSessionStore(state => state.discard);
  const submitting = useSessionStore(state => state.submitting);
  const { data: banks } = useQuery({ queryKey: ['banks'], queryFn: () => get<Bank[]>('/api/banks') });
  const [selection, setSelection] = useState<Set<string> | null>(null);
  const available = entries.filter(entry => !submitting.has(entry.sessionId));
  const selected = available.filter(entry => selection?.has(entry.sessionId));
  const allSelected = available.length > 0 && selected.length === available.length;

  function describe(entry: QuizProgressEntry) {
    const bank = banks?.find(bank => bank.id === entry.bankId)?.name ?? `题库 #${entry.bankId}`;
    const name = entry.kind ? `${entry.kind === 'knowledge' ? '背知识点' : '背题'} · ${bank}` : bank;
    const progress = `第 ${entry.index + 1} / ${entry.total} ${entry.kind === 'knowledge' ? '个知识点' : '题'}`;
    return { name, progress, time: new Date(entry.savedAt).toLocaleString('zh-CN') };
  }

  function resume({ kind, sessionId }: QuizProgressEntry) {
    const activate = kind ? memorizeProgress[kind].activate : activateQuizProgress;
    if (!activate(sessionId)) {
      Message.error('无法打开这轮练习，请检查进度是否仍存在');
      return;
    }
    onClose();
    if (kind) navigate('/memorize', { state: { memorizeTarget: kind } });
    else navigate('/quiz');
  }

  function confirmDelete(items: QuizProgressEntry[]) {
    if (!items.length) return;
    const { name, progress, time } = describe(items[0]);
    const target = items.length === 1 ? '本轮练习' : `选中的 ${items.length} 轮练习`;
    onClose();
    Modal.confirm({
      title: '删除练习进度？',
      content: <>
        {items.length === 1 && <div>「{name}」{progress} · {time}</div>}
        <div>将删除{target}的进度和草稿，保留已提交的作答记录。</div>
      </>,
      okText: '删除进度', cancelText: '取消', okButtonProps: { status: 'danger' },
      onOk: () => discard(items.map(item => item.sessionId))
    });
  }

  return <>
    {(entries.length > 1 || selection) && <div className="paused-quiz-tools">
      {selection ? <>
        <Checkbox disabled={!available.length} checked={allSelected} indeterminate={!!selected.length && !allSelected}
          onChange={checked => setSelection(new Set(checked ? available.map(item => item.sessionId) : []))}>全选</Checkbox>
        <span aria-live="polite">已选 {selected.length} 轮</span>
        <Button type="text" size="mini" onClick={() => setSelection(null)}>取消</Button>
        <Button type="text" size="small" status="danger" icon={<Trash2 size={16} />} disabled={!selected.length}
          aria-label="删除所选进度" title="删除所选进度" onClick={() => confirmDelete(selected)} />
      </> : <>
        <span>练习进度</span>
        <Button type="text" size="mini" disabled={!available.length} onClick={() => setSelection(new Set())}>多选</Button>
      </>}
    </div>}
    {entries.map(entry => {
      const { sessionId } = entry;
      const { name, progress, time } = describe(entry);
      const busy = submitting.has(sessionId);
      const info = <span className="paused-quiz-info">
        <span className="import-card-title">
          <strong title={name}>{name}</strong>
          <span data-state="paused">{busy ? '判分中' : '已暂停'}</span>
        </span>
        <span>{progress} · {time}</span>
      </span>;
      return <article key={sessionId} className="paused-quiz" aria-label={`${name} · ${progress}`}>
        {selection ? <Checkbox className="paused-quiz-select" disabled={busy} checked={!busy && selection.has(sessionId)}
          onChange={checked => {
            const next = new Set(selection);
            if (checked) next.add(sessionId);
            else next.delete(sessionId);
            setSelection(next);
          }}>{info}</Checkbox> : <>
          <button type="button" className="paused-quiz-open" title="点击继续练习" onClick={() => resume(entry)}>
            {info}
          </button>
          <Button className="paused-quiz-delete" size="small" type="text" status="danger" disabled={busy}
            icon={<Trash2 size={16} />} aria-label={`删除「${name}」的练习进度，${progress}，${time}`}
            title={busy ? '判分完成后可删除进度' : '删除练习进度'} onClick={() => confirmDelete([entry])} />
        </>}
      </article>;
    })}
  </>;
}
