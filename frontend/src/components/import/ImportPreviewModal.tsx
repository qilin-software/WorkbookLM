import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Checkbox, Message, Modal, Radio, Space, Tag } from '@arco-design/web-react';
import { get } from '../../lib/api';
import type { Bank } from '../../lib/types';
import type { Connections } from '../ai-connections/types';
import { useImportPreview, type ImportFormat, type ImportMode, type MissingAnswerPolicy } from './useImportPreview';
import { confirmCancel, ImportProgress, type TaskSnapshot } from './ImportProgress';
import './import.css';

const modes = { rules: '仅规则', auto: '智能', ai: 'AI' };
const strategies: Record<string, string> = { ...modes, 'ai-fallback': 'AI 补充解析', 'export-rules': '导出格式规则', hybrid: '规则 + AI 修复' };

function target(data?: Connections) {
  const id = data?.importModelId ?? data?.chatModelId;
  const provider = id && data?.providers.find(p => p.models.some(m => m.id === id));
  if (!provider) return;
  const model = provider.models.find(m => m.id === id);
  if (!model?.modelId) return;
  const name = model.name && model.name !== model.modelId ? model.name + '（' + model.modelId + '）' : model.modelId;
  return {
    key: JSON.stringify([data?.revision, provider.id, provider.endpoint, model.id, model.modelId, name]),
    label: provider.name + ' / ' + name + (data?.importModelId ? '' : ' · 跟随 AI 助手')
  };
}

function Diagnostics({ errors = [], warnings = [] }: { errors?: string[]; warnings?: string[] }) {
  const entries = [...errors.map(text => ({ text, label: '错误' })), ...warnings.map(text => ({ text, label: '警告' }))];
  if (!entries.length) return null;
  return <ul className="import-notices">
    {entries.map(({ text, label }, i) => <li key={i}>
      <Tag color={label === '错误' ? 'red' : 'orange'}>{text.includes('冲突') ? label + ' · 冲突' : label}</Tag> {text}
    </li>)}
  </ul>;
}

export interface ImportPreviewProps {
  background?: boolean;
  minimize?: () => void;
  report?: (snapshot: TaskSnapshot) => void;
  bank: Bank;
  format: ImportFormat;
  file: { name: string; content: string };
  onImported: () => void;
  close: () => void;
}

export function ImportPreviewModal({ bank, format, file, onImported, close, background, minimize, report }: ImportPreviewProps) {
  const [mode, setMode] = useState<ImportMode>('auto');
  const [policy, setPolicy] = useState<MissingAnswerPolicy>('keep');
  const [accepted, setAccepted] = useState(new Set<number>());
  const [consent, setConsent] = useState<string>();
  const [checking, setChecking] = useState(false);
  const [changed, setChanged] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const { preview, selected, setSelected, failure, confirming, result, start, retryPoll, confirm } = useImportPreview(bank.id, onImported);
  const connections = useQuery({
    queryKey: ['ai-connections'], queryFn: () => get<Connections>('/api/ai/connections'),
    enabled: !preview && mode !== 'rules', retry: false, refetchOnMount: 'always'
  });
  const model = target(connections.data);
  const allowAi = mode !== 'rules' && !!model && model.key === consent && !connections.isError;
  const items = preview?.items ?? [];
  const reviewCount = items.filter(item => item.reviewRequired).length;
  const duplicates = items.filter(item => item.duplicate).length;
  const ready = preview?.status === 'ready';
  const running = preview?.status === 'running';
  const title = result ? '导入完成' : ready ? '核对导入内容' : running ? '正在生成预览' : preview ? '预览失败' : '导入设置';

  const state = failure || preview?.status === 'error' || preview?.errors?.length || (ready && !items.length)
    ? 'error' : ready ? 'ready' : 'running';
  const announced = useRef<string>();
  useEffect(() => {
    if (!background) return;
    report?.({ state, preview, failure });
    if (state === announced.current) return;
    announced.current = state;
    if (state === 'ready') Message.success(file.name + ' 已解析，请在「后台任务」中核对并导入');
    if (state === 'error') Message.warning(file.name + ' 需要处理，请查看「后台任务」');
  }, [background, state, preview, failure, report, file.name]);

  function hide() {
    if (confirming) return;
    if (!minimize || !preview || result) return close();
    announced.current = state;
    minimize();
    Message.info(running ? '已转入后台，可在右上角「后台任务」查看进度' : '已收起，可在右上角「后台任务」重新打开');
  }

  async function begin() {
    if (checking) return;
    if (mode !== 'rules') {
      if (!allowAi) return;
      setChecking(true);
      const latest = await connections.refetch();
      if (!mounted.current) return;
      setChecking(false);
      if (latest.isError || target(latest.data)?.key !== consent) {
        setConsent(undefined);
        setChanged(!latest.isError);
        return;
      }
    }
    void start(format, mode, file.content, allowAi, policy);
  }

  if (background) return null;
  const managed = minimize && preview && !result;

  return <Modal visible title={title} style={{ width: 'min(720px, 94vw)' }} maskClosable={false}
    closable={!confirming} escToExit={!confirming} onCancel={hide}
    footer={<Space>
      <Button disabled={confirming} onClick={() => managed ? confirmCancel(file.name, close) : close()}>
        {managed ? '取消任务' : result ? '完成' : running ? '取消预览' : '取消'}
      </Button>
      {!preview && <Button type="primary" loading={checking} disabled={mode !== 'rules' && (!allowAi || connections.isFetching)} onClick={() => void begin()}>开始预览</Button>}
      {managed && <Button disabled={confirming} onClick={hide}>{running ? '后台继续解析' : '收起'}</Button>}
      {running && failure && <Button onClick={retryPoll}>重试获取进度</Button>}
      {ready && !result && <Button type="primary" loading={confirming} disabled={!selected.size} onClick={() => void confirm(accepted)}>确认导入（{selected.size}）</Button>}
    </Space>}>
    <div className="import-preview">
      <div className="import-destination">{file.name} → {bank.name} · {format === 'knowledge' ? '知识点' : '题目'}</div>
      {!preview && <>
        <Radio.Group type="button" value={mode} disabled={checking} onChange={(next: ImportMode) => {
          if (next === 'rules' && policy === 'generate') setPolicy('keep');
          setMode(next); setConsent(undefined); setChanged(false);
        }}>
          {Object.entries(modes).map(([value, label]) => <Radio value={value} key={value}>{label}</Radio>)}
        </Radio.Group>
        <div>{mode === 'rules' ? '按文件格式解析，不向 AI 发送内容。' : mode === 'auto' ? '优先按规则解析，遇到异常时由 AI 辅助处理。' : '由 AI 解析文件原文。'}</div>
        {format !== 'knowledge' && <fieldset className="import-answers">
          <legend>缺失答案处理方式</legend>
          <Radio.Group direction="vertical" value={policy} disabled={checking} onChange={(next: MissingAnswerPolicy) => {
            setPolicy(next); setConsent(undefined);
          }}>
            <Radio value="keep">保留题目，答案留空（推荐）</Radio>
            <Radio value="generate" disabled={mode === 'rules'}>使用 AI 生成参考答案，待人工确认</Radio>
            <Radio value="skip">跳过没有答案的题目</Radio>
          </Radio.Group>
          {mode === 'rules' && <small>生成参考答案需要切换到智能或 AI 模式。</small>}
          {policy === 'generate' && <small>每道缺答案的题目会单独请求模型。未采纳或生成失败的答案将留空。</small>}
        </fieldset>}
        {mode !== 'rules' && (connections.isError ? <div role="alert">无法读取导入模型。<Button size="small" onClick={() => void connections.refetch()}>重试</Button></div>
          : model ? <div className="import-permission">
            <strong>导入模型：{model.label}</strong>
            {changed && <div role="alert">模型配置已更改，请重新核对并授权。</div>}
            <Checkbox checked={allowAi} disabled={checking || connections.isFetching} onChange={checked => {
              setConsent(checked ? model.key : undefined); setChanged(false);
            }}>我允许将本次文件的原文或异常片段发送给上述导入模型{policy === 'generate' ? '，并发送缺答案的题目生成参考答案' : ''}</Checkbox>
          </div> : <div>{connections.isFetching ? '正在读取导入模型…' : '未找到导入模型，请在 AI 连接中配置，或选择仅规则。'}</div>)}
      </>}
      {failure && <div role="alert">{failure}</div>}
      {result ? <>
        <strong>新增 {result.imported}，跳过 {result.skipped}，失败 {result.failed}</strong>
        <div>导入策略：{strategies[result.strategy] ?? result.strategy}</div>
        <Diagnostics errors={result.errors} warnings={preview?.warnings} />
      </> : preview && <>
        <div role={preview.status === 'error' ? 'alert' : 'status'}>
          {preview.message || (preview.status === 'error' ? '无法生成预览，请检查文件或更换模式。' : '')}
          {preview.strategy && <Tag>{strategies[preview.strategy] ?? preview.strategy}</Tag>}
        </div>
        {running && !failure && <ImportProgress preview={preview} />}
        <Diagnostics errors={preview.errors?.filter(text => text !== preview.message)} warnings={preview.warnings} />
        {ready && (!items.length ? <div>没有可导入的条目。</div> : <>
          <div className="import-selection">
            <Checkbox checked={selected.size === items.length} indeterminate={selected.size > 0 && selected.size < items.length} disabled={confirming}
              onChange={checked => { setSelected(new Set(checked ? items.map(item => item.index) : [])); if (!checked) setAccepted(new Set()); }}>全选</Checkbox>
            <span>已选 {selected.size} / {items.length} · 重复 {duplicates} 条{reviewCount > 0 && ` · 需核对 ${reviewCount} 条`}（默认不选）</span>
          </div>
          <ol className="import-items">{items.map(item => <li key={item.index}>
            <Checkbox checked={selected.has(item.index)} disabled={confirming} onChange={checked => {
              const next = new Set(selected);
              if (checked) next.add(item.index); else next.delete(item.index);
              setSelected(next);
              if (!checked) setAccepted(prev => { const copy = new Set(prev); copy.delete(item.index); return copy; });
            }}>{item.title?.split('【阅读材料】')[0].trim() || '条目 ' + item.index}</Checkbox>
            <Tag color={item.source === 'ai' ? 'arcoblue' : undefined}>{item.source === 'ai' ? 'AI' : '规则'}</Tag>
            {item.duplicate && <Tag color="orange">重复</Tag>}
            {item.missingAnswer && (policy === 'keep' ? <Tag>答案留空</Tag> : <Tag color="orange">缺少答案</Tag>)}
            {item.reviewRequired && <Tag color="orange">需核对原题或配套材料</Tag>}
            {item.title?.includes('【阅读材料】') && <details className="import-detail">
              <summary>查看阅读材料</summary>{item.title.slice(item.title.indexOf('【阅读材料】') + '【阅读材料】'.length).trim()}
            </details>}
            {item.detail && <div className="import-detail">{item.detail}</div>}
            {item.suggestedAnswer && <div className="import-suggestion">
              <div>AI 参考答案：{item.suggestedAnswer}</div>
              <Checkbox checked={accepted.has(item.index)} disabled={confirming || !selected.has(item.index)} onChange={checked => {
                const next = new Set(accepted);
                if (checked) next.add(item.index); else next.delete(item.index);
                setAccepted(next);
              }}>已核对，采纳此答案</Checkbox>
            </div>}
          </li>)}</ol>
        </>)}
      </>}
    </div>
  </Modal>;
}
