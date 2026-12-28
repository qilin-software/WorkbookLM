import { useEffect, useRef, useState } from 'react';
import { Message } from '@arco-design/web-react';
import { get, post } from '../../lib/api';
import { friendlyMessage } from '../../lib/errors';

export type ImportFormat = 'markdown' | 'json' | 'pdf' | 'knowledge';
export type ImportMode = 'rules' | 'auto' | 'ai';
export type MissingAnswerPolicy = 'keep' | 'skip' | 'generate';
export interface PreviewItem {
  reviewRequired?: boolean;
  missingAnswer?: boolean;
  suggestedAnswer?: string;
  index: number;
  title: string;
  detail: string;
  duplicate: boolean;
  source: 'rules' | 'ai';
}
export interface Preview {
  status: 'running' | 'ready' | 'error';
  message: string;
  completed: number;
  total: number;
  strategy?: string;
  errors?: string[];
  warnings?: string[];
  items?: PreviewItem[];
}
interface Result {
  imported: number;
  skipped: number;
  failed: number;
  errors: string[];
  strategy: string;
}
interface Job {
  url?: string;
  timer?: number;
  confirming?: boolean;
}

async function cancel(url: string) {
  try {
    await post(url + '/cancel', {});
  } catch {
    Message.warning('未能确认预览任务已停止，请稍后检查。');
  }
}

export function useImportPreview(bankId: number, onImported: () => void) {
  const active = useRef<Job>();
  const [preview, setPreview] = useState<Preview>();
  const [selected, setSelected] = useState(new Set<number>());
  const [failure, setFailure] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<Result>();

  // The dialog owns one job. Closing it or switching banks invalidates late responses.
  useEffect(() => () => {
    const job = active.current;
    active.current = undefined;
    if (job) {
      window.clearTimeout(job.timer);
      if (job.url && !job.confirming) void cancel(job.url);
    }
  }, []);

  async function poll(job: Job) {
    if (!job.url || active.current !== job) return;
    try {
      const next = await get<Preview>(job.url);
      if (active.current !== job) return;
      setPreview(next);
      if (next.status === 'running') {
        job.timer = window.setTimeout(() => void poll(job), 900);
      } else if (next.status === 'ready') {
        setSelected(new Set(next.items?.filter(item => !item.duplicate && !item.reviewRequired).map(item => item.index)));
      } else {
        active.current = undefined;
      }
    } catch (error) {
      if (active.current === job) setFailure(friendlyMessage(error, '无法获取导入进度'));
    }
  }

  async function start(format: ImportFormat, mode: ImportMode, content: string, allowAi: boolean, policy: MissingAnswerPolicy) {
    if (active.current || (mode !== 'rules' && !allowAi)) return;
    const job: Job = {};
    active.current = job;
    setFailure('');
    setPreview({ status: 'running', completed: 0, total: 0, message: '正在创建预览…' });
    const base = '/api/banks/' + bankId + '/import/preview';
    try {
      const { jobId } = await post<{ jobId: string }>(base, { format, mode, content, allowAi: mode !== 'rules' && allowAi, ...(policy === 'keep' ? {} : { missingAnswerPolicy: policy }) });
      job.url = base + '/' + encodeURIComponent(jobId);
      // A user can cancel before the server returns the handle needed to stop the job.
      if (active.current !== job) return void cancel(job.url);
      void poll(job);
    } catch (error) {
      if (active.current !== job) return;
      active.current = undefined;
      setPreview(undefined);
      setFailure(friendlyMessage(error, '无法创建导入预览'));
    }
  }

  async function confirm(accepted: Set<number>) {
    const job = active.current;
    if (!job?.url || job.confirming || preview?.status !== 'ready' || !selected.size) return;
    const indices = (preview.items ?? []).filter(item => selected.has(item.index)).map(item => item.index);
    job.confirming = true;
    setConfirming(true);
    setFailure('');
    try {
      const acceptedAnswers = indices.filter(index => accepted.has(index));
      const response = await post<Result>(job.url + '/confirm', { indices, ...(acceptedAnswers.length ? { acceptedAnswers } : {}) });
      active.current = undefined;
      setResult(response);
      onImported();
    } catch (error) {
      job.confirming = false;
      setFailure(friendlyMessage(error, '确认导入失败，请核对后重试'));
    } finally {
      setConfirming(false);
    }
  }

  function retryPoll() {
    setFailure('');
    if (active.current) void poll(active.current);
  }

  return { preview, selected, setSelected, failure, confirming, result, start, retryPoll, confirm };
}
