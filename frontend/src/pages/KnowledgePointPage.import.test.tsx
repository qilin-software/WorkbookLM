import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ImportTaskEntry, ImportTasks } from '../components/import/ImportTasks';
import { SmartImportButton } from '../components/import/SmartImportButton';
import { KnowledgePointPage } from './KnowledgePointPage';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../lib/api', async importOriginal => ({ ...await importOriginal<typeof import('../lib/api')>(), get, post }));

const base = '/api/banks/37/import/preview';
const job = base + '/task-1';
const content = '# 待导入文档';
const running = { status: 'running', message: '正在解析', completed: 2, total: 0 };
const ready = {
  status: 'ready', message: '请核对', completed: 3, total: 3, strategy: 'auto',
  errors: ['第 3 行缺少标题'], warnings: ['答案冲突：两处答案不同', '章节未识别'],
  items: [
    { index: 42, title: '第一节', detail: '待核对原文', duplicate: false, source: 'rules' },
    { index: 7, title: '第二节', detail: '补充内容', duplicate: false, source: 'ai' },
    { index: 91, title: '第三节', detail: '与已有知识点重复', duplicate: true, source: 'rules' }
  ]
};
const models = (importModelId: string | null) => ({
  revision: 1, chatModelId: 'chat', importModelId,
  providers: [{ id: 'org', name: '我的供应商', endpoint: 'https://example.org', models: [
    { id: 'chat', name: '助手', modelId: 'chat-model' }, { id: 'import', name: '解析器', modelId: 'parse-model' }
  ] }]
});
const poll = vi.fn();
const config = vi.fn();

beforeEach(() => {
  vi.stubGlobal('api', undefined);
  config.mockResolvedValue(models('import'));
  poll.mockResolvedValue(ready);
  get.mockImplementation(async (url: string) => {
    if (url === '/api/banks') return [{ id: 37, name: '文档库' }];
    if (url === '/api/ai/connections') return config();
    if (url === job) return poll();
    return [];
  });
  post.mockImplementation(async (url: string) => url === base ? { jobId: 'task-1' } :
    { imported: 1, failed: 0, skipped: 0, errors: [], strategy: 'auto' });
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

async function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={['/knowledge?bankId=37']}><KnowledgePointPage /></MemoryRouter>
  </QueryClientProvider>);
  await waitFor(() => expect(screen.getByRole('button', { name: '导入 Markdown' })).toBeEnabled());
  const button = screen.getByRole('button', { name: '导入 Markdown' });
  const input = button.parentElement!.querySelector('input[type="file"]')!;
  fireEvent.change(input, { target: { files: [new File([content], '笔记.md')] } });
  await screen.findByText('开始预览');
  return view;
}
const start = () => screen.getByRole('button', { name: '开始预览' });
const authorize = async () => {
  const box = await screen.findByRole('checkbox', { name: /我允许将本次文件/ });
  await waitFor(() => expect(box).toBeEnabled());
  fireEvent.click(box);
};
const rules = () => { fireEvent.click(screen.getByText('仅规则')); fireEvent.click(start()); };

it('默认智能需授权，预览后按服务端下标写入勾选项，并刷新知识点', async () => {
  await open();
  expect(await screen.findByText(/我的供应商.*解析器.*parse-model/)).toBeVisible();
  expect(start()).toBeDisabled();
  fireEvent.click(start());
  expect(post).not.toHaveBeenCalled();
  await authorize();
  fireEvent.click(start());
  await screen.findByText('待核对原文');
  expect(post.mock.calls).toEqual([[base, { format: 'knowledge', mode: 'auto', content, allowAi: true }]]);
  expect(screen.getByText(/第 3 行缺少标题/)).toBeVisible();
  expect(screen.getByText(/答案冲突：两处答案不同/)).toBeVisible();
  expect(screen.getByText(/章节未识别/)).toBeVisible();
  expect(screen.getByRole('checkbox', { name: '第三节' })).not.toBeChecked();
  fireEvent.click(screen.getByText('第一节'));
  fireEvent.click(screen.getByText('第二节'));
  expect(screen.getByRole('button', { name: '确认导入（0）' })).toBeDisabled();
  fireEvent.click(screen.getByText('第二节'));
  get.mockClear();
  fireEvent.click(screen.getByText('确认导入（1）'));
  await screen.findByText('导入完成');
  expect(post).toHaveBeenLastCalledWith(job + '/confirm', { indices: [7] });
  expect(get).toHaveBeenCalledWith('/api/knowledge-points?bankId=37');
});

it('切换到 AI 和授权后模型变化都需要重新授权，未设置导入模型时显示助手模型', async () => {
  await open();
  await authorize();
  fireEvent.click(screen.getByText('AI'));
  expect(start()).toBeDisabled();
  await authorize();
  config.mockResolvedValue(models(null));
  fireEvent.click(start());
  await screen.findByText(/chat-model.*跟随 AI 助手/);
  expect(start()).toBeDisabled();
  expect(post).not.toHaveBeenCalled();
  await authorize();
  fireEvent.click(start());
  await screen.findByText('请核对');
  expect(post).toHaveBeenCalledWith(base, { format: 'knowledge', mode: 'ai', content, allowAi: true });
  fireEvent.click(screen.getByText('取消'));
  await waitFor(() => expect(post).toHaveBeenLastCalledWith(job + '/cancel', {}));
});

it('总批数未知不伪造百分比，继续轮询后可以取消', async () => {
  poll.mockResolvedValueOnce(running).mockResolvedValue({ ...running, total: 5 });
  await open();
  rules();
  expect(await screen.findByRole('progressbar')).not.toHaveAttribute('value');
  await waitFor(() => expect(screen.getByRole('progressbar')).toHaveAttribute('max', '5'), { timeout: 2500 });
  expect(screen.getByRole('progressbar')).toHaveAttribute('value', '2');
  fireEvent.click(screen.getByText('取消预览'));
  await waitFor(() => expect(post).toHaveBeenLastCalledWith(job + '/cancel', {}));
  expect(post).toHaveBeenCalledTimes(2);
});

it('创建任务期间取消，拿到迟到的 jobId 后只补发取消', async () => {
  let resolve!: (value: { jobId: string }) => void;
  post.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await open();
  rules();
  fireEvent.click(screen.getByText('取消预览'));
  resolve({ jobId: 'task-1' });
  await waitFor(() => expect(post).toHaveBeenLastCalledWith(job + '/cancel', {}));
  expect(poll).not.toHaveBeenCalled();
});

it('模型不可用不影响仅规则，任务失败显示具体诊断且不能确认', async () => {
  config.mockRejectedValue(new Error('offline'));
  poll.mockResolvedValue({ ...running, status: 'error', message: '解析失败', errors: ['文档无内容'] });
  await open();
  await screen.findByText(/无法读取导入模型/);
  expect(start()).toBeDisabled();
  rules();
  await screen.findByText(/文档无内容/);
  expect(screen.queryByText(/确认导入/)).toBeNull();
  expect(post.mock.calls).toEqual([[base, { format: 'knowledge', mode: 'rules', content, allowAi: false }]]);
});

it('转后台后切页保留任务，预览完成不自动写库，逐条确认后才采纳参考答案', async () => {
  const client = new QueryClient();
  const onImported = vi.fn();
  const view = (inBank: boolean) => <QueryClientProvider client={client}><ImportTasks>
    <ImportTaskEntry />
    {inBank ? <SmartImportButton bank={{ id: 37, name: '文档库' } as import('../lib/types').Bank} format="json" onImported={onImported} /> : <div>其他页面</div>}
  </ImportTasks></QueryClientProvider>;
  poll.mockResolvedValueOnce(running).mockResolvedValue({ ...ready, items: ready.items.slice(0, 2).map(item => ({ ...item, missingAnswer: true, suggestedAnswer: 'A' })) });
  const { container, rerender } = render(view(true));
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(['[]'], '卷子.json')] } });
  fireEvent.click(await screen.findByText('使用 AI 生成参考答案，待人工确认'));
  fireEvent.click(await screen.findByText(/我允许将本次文件/));
  fireEvent.click(screen.getByText('开始预览'));
  fireEvent.click(await screen.findByText('后台继续解析'));
  rerender(view(false));
  expect(screen.getByText('其他页面')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /后台任务/ }));
  expect(screen.getByText('卷子.json')).toBeVisible();
  const task = await screen.findByRole('button', { name: '核对并导入' }, { timeout: 3500 });
  expect(post.mock.calls).toEqual([[base, { format: 'json', mode: 'auto', content: '[]', allowAi: true, missingAnswerPolicy: 'generate' }]]);
  fireEvent.click(task);
  fireEvent.click((await screen.findAllByText('已核对，采纳此答案'))[1]);
  fireEvent.click(document.querySelector<HTMLElement>('.arco-modal-close-icon')!);
  fireEvent.click(screen.getByRole('button', { name: /后台任务/ }));
  fireEvent.click(screen.getByRole('button', { name: '核对并导入' }));
  expect(screen.getAllByRole('checkbox', { name: '已核对，采纳此答案' })[1]).toBeChecked();
  fireEvent.click(screen.getByText('确认导入（2）'));
  await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1));
  expect(post).toHaveBeenLastCalledWith(job + '/confirm', { indices: [42, 7], acceptedAnswers: [7] });
});

it('关闭进度和任务面板保留轮询；只有二次确认才取消指定任务', async () => {
  poll.mockResolvedValue({ ...running, total: 5 });
  const { container } = render(<QueryClientProvider client={new QueryClient()}><ImportTasks>
    <ImportTaskEntry />
    <SmartImportButton bank={{ id: 37, name: '文档库' } as import('../lib/types').Bank} format="json" onImported={vi.fn()} />
  </ImportTasks></QueryClientProvider>);
  const toggle = () => fireEvent.click(screen.getByRole('button', { name: /后台任务/ }));
  toggle();
  expect(screen.getByText('暂无后台任务')).toBeVisible();
  fireEvent.mouseDown(document.body);
  expect(screen.queryByText('暂无后台任务')).toBeNull();
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(['[]'], '模拟题.json')] } });
  await screen.findByText('开始预览');
  rules();
  await screen.findByText('正在解析');
  fireEvent.click(document.querySelector<HTMLElement>('.arco-modal-close-icon')!);
  toggle();
  expect(screen.getByRole('progressbar')).toHaveAttribute('value', '2');
  expect(screen.getByText(/40%/)).toBeVisible();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('progressbar')).toBeNull();
  await waitFor(() => expect(poll).toHaveBeenCalledTimes(2), { timeout: 2500 });
  toggle();
  fireEvent.click(screen.getByText('查看详情'));
  fireEvent.click(screen.getByText('后台继续解析'));
  toggle();
  fireEvent.click(screen.getByText('取消任务'));
  expect(post).toHaveBeenCalledTimes(1);
  fireEvent.click(await screen.findByText('确认取消'));
  await waitFor(() => expect(post).toHaveBeenLastCalledWith(job + '/cancel', {}));
  expect(post).toHaveBeenCalledTimes(2);
});

it('两个文件同时解析时只取消指定任务，另一个仍可打开并核对', async () => {
  const second = base + '/task-2';
  post.mockResolvedValueOnce({ jobId: 'task-1' }).mockResolvedValueOnce({ jobId: 'task-2' });
  get.mockImplementation(async (url: string) => {
    if (url === '/api/ai/connections') return models('import');
    if (url === job) return { ...running, message: '正在生成参考答案', total: 8 };
    if (url === second) return { ...ready, errors: [], warnings: [] };
    throw new Error(url);
  });
  const { container } = render(<QueryClientProvider client={new QueryClient()}><ImportTasks>
    <ImportTaskEntry />
    <SmartImportButton bank={{ id: 37, name: '文档库' } as import('../lib/types').Bank} format="json" onImported={vi.fn()} />
  </ImportTasks></QueryClientProvider>);
  async function add(name: string) {
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(['[]'], name)] } });
    await screen.findByText('开始预览');
    rules();
  }
  await add('甲.json');
  fireEvent.click(await screen.findByText('后台继续解析'));
  await add('乙.json');
  fireEvent.click(await screen.findByText('收起'));
  fireEvent.click(screen.getByRole('button', { name: /后台任务，2 项/ }));
  expect(screen.getByText(/已处理 2 \/ 8 题/)).toBeVisible();
  fireEvent.click(screen.getAllByText('取消任务')[0]);
  fireEvent.click(await screen.findByText('确认取消'));
  await waitFor(() => expect(post).toHaveBeenLastCalledWith(job + '/cancel', {}));
  fireEvent.click(screen.getByRole('button', { name: /后台任务，1 项，待确认/ }));
  expect(screen.queryByText('甲.json')).toBeNull();
  fireEvent.click(screen.getByText('核对并导入'));
  expect(screen.getByText(/乙.json → 文档库/)).toBeVisible();
  expect(post).toHaveBeenCalledTimes(3);
});

it('需核对的听力题默认不选，正常空答案题仍勾选，阅读材料可以展开', async () => {
  poll.mockResolvedValue({ ...ready, items: [
    { ...ready.items[0], title: '第 1 题', missingAnswer: true, reviewRequired: true },
    { ...ready.items[1], title: 'Which one?\n\n【阅读材料】\nThe article.', missingAnswer: true }
  ] });
  await open();
  rules();
  expect(await screen.findByRole('checkbox', { name: '第 1 题' })).not.toBeChecked();
  expect(screen.getByRole('checkbox', { name: 'Which one?' })).toBeChecked();
  fireEvent.click(screen.getByText('查看阅读材料'));
  expect(screen.getByText('The article.')).toBeVisible();
  fireEvent.click(screen.getByText('确认导入（1）'));
  await waitFor(() => expect(post).toHaveBeenLastCalledWith(job + '/confirm', { indices: [7] }));
});
