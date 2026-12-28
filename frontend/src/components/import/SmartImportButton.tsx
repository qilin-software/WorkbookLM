import { useRef, useState } from 'react';
import { Button, Message } from '@arco-design/web-react';
import { Braces, FileType, FileUp } from 'lucide-react';
import type { Bank } from '../../lib/types';
import { useStartImport } from './ImportTasks';
import { ImportPreviewModal } from './ImportPreviewModal';
import type { ImportFormat } from './useImportPreview';

const markdown = { label: 'Markdown', accept: '.md,.markdown,.txt', icon: FileUp };
const formats = {
  markdown,
  knowledge: markdown,
  json: { label: 'JSON', accept: '.json,application/json', icon: Braces },
  pdf: { label: 'PDF', accept: 'application/pdf,.pdf', icon: FileType }
};

function readFile(file: File, pdf: boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result);
      resolve(pdf ? text.slice(text.indexOf(',') + 1) : text);
    };
    reader.onerror = reader.onabort = () => reject(new Error('读取失败'));
    if (pdf) reader.readAsDataURL(file);
    else reader.readAsText(file);
  });
}

interface Props {
  bank?: Bank;
  format: ImportFormat;
  onImported: () => void;
}

export function SmartImportButton({ bank, format, onImported }: Props) {
  const { label, icon: Icon, accept } = formats[format];
  const startImport = useStartImport();
  const fileInput = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [file, setFile] = useState<{ name: string; content: string }>();

  async function pick(browserFile?: File) {
    if (!bank) return;
    if (!browserFile && (format === 'pdf' || !window.api?.dialog)) {
      fileInput.current?.click();
      return;
    }
    setReading(true);
    try {
      const source = browserFile
        ? { canceled: false, path: browserFile.name, content: await readFile(browserFile, format === 'pdf') }
        : await window.api!.dialog.openTextFile(format === 'json' ? ['json'] : ['md', 'markdown', 'txt']);
      if (source.canceled) return;
      if (!source.content?.trim()) return void Message.warning('文件为空，请重新选择');
      const picked = { name: source.path?.split(/[\\/]/).pop() || label, content: source.content };
      if (startImport) startImport({ bank, format, file: picked, onImported });
      else setFile(picked);
    } catch {
      Message.error('无法读取文件，请重新选择');
    } finally {
      setReading(false);
    }
  }

  return <>
    <Button icon={<Icon size={16} />} loading={reading} disabled={!bank || !!file} onClick={() => void pick()}>导入 {label}</Button>
    <input ref={fileInput} hidden type="file" accept={accept} onChange={event => {
      const selected = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (selected) void pick(selected);
    }} />
    {file && bank && <ImportPreviewModal bank={bank} format={format} file={file} onImported={onImported} close={() => setFile(undefined)} />}
  </>;
}
