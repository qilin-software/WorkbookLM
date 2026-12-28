import { Modal } from '@arco-design/web-react';
import type { Preview } from './useImportPreview';

export interface TaskSnapshot {
  state: 'running' | 'ready' | 'error';
  preview?: Preview;
  failure: string;
}

export function confirmCancel(name: string, cancel: () => void) {
  Modal.confirm({
    title: '取消导入任务？',
    content: `将停止处理「${name}」并丢弃未导入的预览。`,
    okText: '确认取消', cancelText: '保留任务', okButtonProps: { status: 'danger' }, onOk: cancel
  });
}

export function ImportProgress({ preview }: { preview: Preview }) {
  const { completed, total, message } = preview;
  const unit = message.includes('生成参考答案') ? '题' : '批';
  return <div className="import-progress">
    <progress aria-label="预览进度" max={total || 1} value={total > 0 ? completed : undefined} />
    {total > 0 ? `已处理 ${completed} / ${total} ${unit} · ${Math.floor(completed * 100 / total)}%`
      : completed ? `已处理 ${completed} ${unit}（总数未知）` : '正在处理，等待进度更新…'}
  </div>;
}
