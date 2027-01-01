import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Empty, Select, Space, Spin, Tag, Tree, Typography } from '@arco-design/web-react';
import { Play } from 'lucide-react';
import { get } from '../../lib/api';
import type { Bank, KnowledgePoint, Question } from '../../lib/types';
import { buildKnowledgeTree } from '../../lib/knowledgeTree';
import type { KnowledgeTreeNode } from '../../lib/knowledgeTree';
import { readSessionCurveConfig } from '../../lib/sessionCurve';
import { PracticeSettingsHeader } from '../../components/PracticeControls';
import { KnowledgeMemorizeSession } from './KnowledgeMemorizeSession';
import { usePersistSlice } from '../../hooks/useViewState';
import { captureKeySet, putScoped, readKeySet, readPageSlice } from '../../lib/viewState';
import { useRegisterPageContext } from '../../hooks/useRegisterPageContext';
import { loadKnowledgeMemorizeProgress } from '../../lib/practiceProgress';

interface TreeDatum {
  key: string;
  title: string;
  children?: TreeDatum[];
}

function toTreeData(nodes: KnowledgeTreeNode[]): TreeDatum[] {
  return nodes.map((node) => ({
    key: String(node.id),
    title: `${node.title}（${subtreeCount(node)}）`,
    children: node.children.length ? toTreeData(node.children) : undefined
  }));
}

/** 子树内的知识点数量（不含虚拟根节点），用于节点标题展示。 */
function subtreeCount(node: KnowledgeTreeNode): number {
  return node.children.reduce((sum, child) => sum + subtreeCount(child), node.id !== 0 ? 1 : 0);
}

/**
 * 背知识点面板（练习 → 背诵）：轻量知识树勾选背诵范围 + 记忆曲线设置 + 开始背诵。
 * 与「知识点」阅读页解耦：这里只保留背诵所需的选材与会话流程。
 */
export function KnowledgeMemorizePanel({ contextActive = true }: { contextActive?: boolean } = {}): JSX.Element {
  const [restoredProgress, setRestoredProgress] = useState(() => loadKnowledgeMemorizeProgress());
  const banksQuery = useQuery({ queryKey: ['banks'], queryFn: () => get<Bank[]>('/api/banks') });
  const cachedPractice = readPageSlice('practice');
  const [bankId, setBankId] = useState<number | undefined>(restoredProgress?.bankId ?? cachedPractice.knowledgeBankId);
  const resolvedBankId = bankId ?? banksQuery.data?.[0]?.id;
  useEffect(() => {
    const banks = banksQuery.data;
    if (restoredProgress || !banks?.length || bankId === undefined) return;
    if (!banks.some((bank) => bank.id === bankId)) setBankId(undefined);
  }, [bankId, banksQuery.data, restoredProgress]);
  const pointsQuery = useQuery({
    queryKey: ['knowledge-points', resolvedBankId],
    queryFn: () => get<KnowledgePoint[]>(`/api/knowledge-points${resolvedBankId ? `?bankId=${resolvedBankId}` : ''}`),
    enabled: resolvedBankId !== undefined
  });
  const questionsQuery = useQuery({ queryKey: ['knowledge-questions', resolvedBankId], queryFn: () => get<Question[]>(`/api/banks/${resolvedBankId}/questions`), enabled: resolvedBankId !== undefined });

  const points = pointsQuery.data ?? [];
  const currentBank = banksQuery.data?.find((bank) => bank.id === resolvedBankId);
  const tree = useMemo(() => buildKnowledgeTree(points, currentBank ? currentBank.name : '全部知识点'), [points, currentBank]);
  const treeData = useMemo(() => toTreeData(tree.roots), [tree]);
  const allKeys = useMemo(() => tree.flatList.map((node) => String(node.id)), [tree]);
  const topKeys = useMemo(() => tree.roots.map((node) => String(node.id)), [tree]);

  // 默认全选当前知识库；级联勾选（勾父带子）；勾选范围按库记忆
  const [checkedKeys, setCheckedKeys] = useState<string[] | undefined>(
    () => readKeySet(cachedPractice.knowledgeChecked, cachedPractice.knowledgeBankId) ?? undefined
  );
  // 记忆套用完成要用 state 表达：若套用结果与当前勾选相同，React 会跳过重渲染，
  // 用 ref 做门闩会让写入器永远不再运行，题库切换就记不下来。
  const [hydratedBank, setHydratedBank] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (resolvedBankId === undefined || hydratedBank === resolvedBankId) return;
    setCheckedKeys(readKeySet(cachedPractice.knowledgeChecked, resolvedBankId) ?? undefined);
    setHydratedBank(resolvedBankId);
  }, [resolvedBankId, hydratedBank]); // eslint-disable-line react-hooks/exhaustive-deps -- cachedPractice 每次渲染重读
  const effectiveChecked = useMemo(() => new Set(checkedKeys ?? allKeys), [checkedKeys, allKeys]);
  // 背诵清单 = 勾选范围 ∩ 叶子卡片：父节点/章节节点只用于圈定范围，不作为背诵条目；顺序 = 文档树顺序
  const selectedIds = useMemo(() => tree.flatList.filter((node) => node.children.length === 0 && effectiveChecked.has(String(node.id))).map((node) => node.id), [tree, effectiveChecked]);

  const [curveSummary, setCurveSummary] = useState(() => readSessionCurveConfig());
  const [sessionIds, setSessionIds] = useState<number[] | undefined>(restoredProgress?.sessionIds);
  useRegisterPageContext({ kind: 'knowledge', title: '背知识点（未开始）', route: '/practice',
    bankId: resolvedBankId, selectedIds, truncated: points.length > 20,
    markdown: points.slice(0, 20).map((p) => `知识点 #${p.id}：${p.title}`).join('\n')
  }, contextActive && !sessionIds?.length);

  const finishSession = (): void => {
    setCurveSummary(readSessionCurveConfig());
    setRestoredProgress(null);
    setSessionIds(undefined);
  };


  // 勾选覆盖整棵树时等价于「全选」，按 all 哨兵存，避免写入上千个节点 key。
  // 本库勾选尚未套用前（hydratedBank 不匹配）不写，避免用上一个库的勾选覆盖记忆。
  const checkedForCache = checkedKeys && allKeys.length > 0 && checkedKeys.length >= allKeys.length ? undefined : checkedKeys;
  usePersistSlice('practice', hydratedBank !== resolvedBankId ? {} : {
    knowledgeBankId: resolvedBankId,
    knowledgeChecked: putScoped(cachedPractice.knowledgeChecked, resolvedBankId, captureKeySet(checkedForCache))
  });

  if (sessionIds?.length) {
    return <main className="page quiz-page">
      <KnowledgeMemorizeSession
        heading={currentBank?.name ?? '背知识点'} bankId={resolvedBankId}
        contextActive={contextActive} points={points} questions={questionsQuery.data ?? []}
        ids={sessionIds} initialProgress={restoredProgress} onFinish={finishSession}
      />
    </main>;
  }

  const leafCount = tree.flatList.filter(node => node.children.length === 0).length;
  const allSelected = selectedIds.length === leafCount;
  return <main className="page quiz-page">
    <div className="page-heading quiz-setup-heading">
      <h1>背知识点</h1>
      <Button type="primary" icon={<Play size={16} />} disabled={!selectedIds.length || hydratedBank !== resolvedBankId}
        onClick={() => setSessionIds([...selectedIds])}>开始背知识点</Button>
    </div>
    <section className="panel study-setup-panel">
      <PracticeSettingsHeader config={curveSummary} onSaved={setCurveSummary} count={selectedIds.length} />
      <div className="panel-body">
        <Space direction="vertical" style={{ width: '100%' }} size="large">
          <div><Typography.Text type="secondary">知识库</Typography.Text>
            <Select value={resolvedBankId} onChange={value => setBankId(Number(value))}
              placeholder="选择知识库" style={{ width: '100%', marginTop: 8 }}>
              {banksQuery.data?.map(bank => <Select.Option key={bank.id} value={bank.id}>{bank.name}</Select.Option>)}
            </Select>
          </div>
          {points.length ? <>
            <Space wrap>
              <Button onClick={() => setCheckedKeys(allSelected ? [] : undefined)}>
                {allSelected ? '取消全选' : '全选'}（{leafCount}）
              </Button>
              <Tag color="arcoblue">已选 {selectedIds.length} 个知识点</Tag>
              <Typography.Text type="secondary">勾选章节可选中整章，背诵时只展示末级知识点。</Typography.Text>
            </Space>
            <div className="memorize-tree">
              <Tree checkable blockNode checkedKeys={checkedKeys ?? allKeys} defaultExpandedKeys={topKeys}
                treeData={treeData} onCheck={keys => setCheckedKeys((keys as string[]) ?? [])} />
            </div>
          </> : pointsQuery.isLoading ? <Spin /> : <Empty description="该知识库暂无知识点，请先到「知识点」页导入或新建" />}
        </Space>
      </div>
    </section>
  </main>;
}
