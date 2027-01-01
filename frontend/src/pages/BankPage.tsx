import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Checkbox, Empty, Input, Message, Modal, Popconfirm, Space, Spin, Tag, Typography } from '@arco-design/web-react';
import type { RefInputType } from '@arco-design/web-react/es/Input/interface';
import { BookOpenText, Edit3, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { del, get, post, put } from '../lib/api';
import { friendlyMessage } from '../lib/errors';
import type { Bank, Question } from '../lib/types';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { MarkdownContent } from '../components/markdown/MarkdownRenderer';
import { ExportActions } from '../components/ExportActions';
import { SmartImportButton } from '../components/import/SmartImportButton';
import { questionExportDocument } from '../lib/export';
import { QuestionEditorModal } from '../components/QuestionEditorModal';
import { questionTypeColor, questionTypeLabel } from '../lib/quiz';
import { usePersistSlice } from '../hooks/useViewState';
import { captureIdSet, putScoped, readIdSet, readPageSlice } from '../lib/viewState';
import { matchesAny } from '../lib/shortcuts';
import { useUiStore } from '../stores/uiStore';
import { useRegisterPageContext } from '../hooks/useRegisterPageContext';
import { questionsToMarkdown } from '../lib/aiContext';

const { Text } = Typography;

/** Which UI surface is editing the bank name — list (left) vs header (right). Never both. */
type BankRenameSurface = 'list' | 'header';

function PageHeading({ onCreate, bank, onImported }: { onCreate: () => void; bank?: Bank; onImported: () => void }): JSX.Element {
  return (
    <div className="route-command-row">
      <div className="route-command-row__context">
        <h1 className="route-workspace__sr-only">题库</h1>
        <p className="route-workspace__sr-only">导入、整理并进入练习</p>
        <p className="route-workspace__sr-only">导入 Markdown、JSON 或 PDF 题库，管理题目并进入练习。</p>
      </div>
      <Space wrap className="route-command-row__actions">
        {(['pdf', 'markdown', 'json'] as const).map(format => (
          <SmartImportButton key={format + bank?.id} bank={bank} format={format} onImported={onImported} />
        ))}
        <Button type="primary" icon={<Plus size={16} />} onClick={onCreate}>新建题库</Button>
      </Space>
    </div>
  );
}

export function BankPage(): JSX.Element {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const linkedBankId = Number(searchParams.get('bankId')) || undefined;
  const linkedQuestionId = Number(searchParams.get('questionId')) || undefined;
  const cachedBanks = readPageSlice('banks');
  const [selectedId, setSelectedId] = useState<number | undefined>(linkedBankId ?? cachedBanks.selectedId);
  const [createVisible, setCreateVisible] = useState(false);
  const [newName, setNewName] = useState('');
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<number[]>([]);
  const [hydratedBank, setHydratedBank] = useState<number | undefined>(undefined);
  const [editor, setEditor] = useState<{ question?: Question }>();
  const [renamingId, setRenamingId] = useState<number>();
  const [renameSurface, setRenameSurface] = useState<BankRenameSurface | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const listRenameInputRef = useRef<RefInputType>(null);
  const headerRenameInputRef = useRef<RefInputType>(null);
  const banksQuery = useQuery({ queryKey: ['banks'], queryFn: () => get<Bank[]>('/api/banks') });
  const questionsQuery = useQuery({
    queryKey: ['questions', selectedId],
    queryFn: () => get<Question[]>(`/api/banks/${selectedId}/questions`),
    enabled: selectedId !== undefined
  });

  useEffect(() => {
    if (selectedId === undefined && banksQuery.data?.length) setSelectedId(banksQuery.data[0].id);
  }, [banksQuery.data, selectedId]);
  useEffect(() => {
    const banks = banksQuery.data;
    if (!banks?.length || selectedId === undefined) return;
    if (!banks.some((bank) => bank.id === selectedId)) setSelectedId(undefined);
  }, [banksQuery.data, selectedId]);
  useEffect(() => {
    if (!questionsQuery.data) return;
    const available = new Set(questionsQuery.data.map((question) => question.id));
    setSelectedQuestionIds((ids) => ids.filter((id) => available.has(id)));
  }, [questionsQuery.data]);
  // 每个题库各自记住勾选：切回某个库时恢复它自己的选择，而不是清空。
  useEffect(() => {
    const questions = questionsQuery.data;
    if (!questions || selectedId === undefined || hydratedBank === selectedId) return;
    setHydratedBank(selectedId);
    setSelectedQuestionIds(readIdSet(cachedBanks.selection, selectedId, questions.map((question) => question.id)) ?? []);
  }, [questionsQuery.data, selectedId, hydratedBank]); // eslint-disable-line react-hooks/exhaustive-deps -- cachedBanks 每次渲染重读
  usePersistSlice('banks', hydratedBank === selectedId ? {
    selectedId,
    selection: putScoped(
      cachedBanks.selection,
      selectedId,
      captureIdSet(selectedQuestionIds, questionsQuery.data?.length ?? 0)
    )
  } : {});

  /** Invalidate bank lists everywhere (quiz / memorize / knowledge selectors). */
  const invalidateBanksEverywhere = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['banks'] });
  };

  const invalidate = () => {
    invalidateBanksEverywhere();
    void queryClient.invalidateQueries({ queryKey: ['questions', selectedId] });
    void queryClient.invalidateQueries({ queryKey: ['knowledge-questions', selectedId] });
    void queryClient.invalidateQueries({ queryKey: ['study-questions', selectedId] });
    void queryClient.invalidateQueries({ queryKey: ['quiz-questions', selectedId] });
    void queryClient.invalidateQueries({ queryKey: ['wrong'] });
  };

  const onQuestionSaved = (saved: Question) => {
    queryClient.setQueryData<Question[]>(['questions', saved.bankId], (previous) =>
      previous?.map((item) => item.id === saved.id ? saved : item)
    );
    invalidate();
  };

  const createMutation = useMutation({
    mutationFn: () => post<Bank>('/api/banks', { name: newName.trim(), description: '', sourceType: 'markdown' }),
    onSuccess: (bank) => {
      setCreateVisible(false);
      setNewName('');
      setSelectedId(bank.id);
      invalidate();
      Message.success('题库已创建');
    },
    onError: (error) => Message.error(friendlyMessage(error, '题库创建失败，请稍后重试'))
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => del<void>(`/api/banks/${id}`),
    onSuccess: () => {
      setSelectedId(undefined);
      cancelRename();
      invalidate();
      Message.success('题库已删除');
    },
    onError: (error) => Message.error(friendlyMessage(error, '题库删除失败，请稍后重试'))
  });

  const renameMutation = useMutation({
    mutationFn: ({ id, name }: { id: number; name: string }) => put<Bank>(`/api/banks/${id}`, { name }),
    onSuccess: (bank) => {
      cancelRename();
      // Prefer cache write so open quiz/memorize dropdowns refresh immediately
      queryClient.setQueryData<Bank[]>(['banks'], (prev) =>
        (prev ?? []).map((item) => (item.id === bank.id ? { ...item, name: bank.name } : item))
      );
      invalidateBanksEverywhere();
      Message.success('题库名称已更新');
    },
    onError: (error) => Message.error(friendlyMessage(error, '题库重命名失败，请稍后重试'))
  });

  useEffect(() => {
    if (renamingId === undefined || !renameSurface) return;
    const timer = window.setTimeout(() => {
      const input = (renameSurface === 'list' ? listRenameInputRef : headerRenameInputRef).current?.dom;
      if (!input) return;
      input.focus();
      input.select();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [renamingId, renameSurface]);

  const beginRename = (bank: Bank, surface: BankRenameSurface, event?: React.MouseEvent | React.KeyboardEvent): void => {
    event?.stopPropagation();
    event?.preventDefault();
    if (renameMutation.isPending) return;
    // Only select bank when renaming from the list; header rename keeps current selection.
    if (surface === 'list') setSelectedId(bank.id);
    setRenameDraft(bank.name);
    setRenamingId(bank.id);
    setRenameSurface(surface);
  };

  const cancelRename = (): void => {
    setRenamingId(undefined);
    setRenameSurface(null);
    setRenameDraft('');
  };

  const commitRename = (bank: Bank, surface: BankRenameSurface): void => {
    if (renameMutation.isPending) return;
    // Ignore blur from the surface that is no longer active
    if (renamingId !== bank.id || renameSurface !== surface) return;
    const name = renameDraft.trim();
    if (!name) {
      Message.warning('题库名称不能为空');
      const input = (surface === 'list' ? listRenameInputRef : headerRenameInputRef).current?.dom;
      input?.focus();
      input?.select();
      return;
    }
    if (name === bank.name) {
      cancelRename();
      return;
    }
    renameMutation.mutate({ id: bank.id, name });
  };

  const deleteQuestionMutation = useMutation({
    mutationFn: (id: number) => del<void>(`/api/questions/${id}`),
    onSuccess: () => { invalidate(); Message.success('题目已删除'); },
    onError: (error) => Message.error(friendlyMessage(error, '题目删除失败，请稍后重试'))
  });

  const selectedBank = banksQuery.data?.find((bank) => bank.id === selectedId);
  const questions = questionsQuery.data ?? [];
  const selectedQuestions = questions.filter((question) => selectedQuestionIds.includes(question.id));
  const allSelected = questions.length > 0 && selectedQuestionIds.length === questions.length;
  useEffect(() => { if (linkedBankId) setSelectedId(linkedBankId); }, [linkedBankId]);
  const linkedQuestionAvailable = selectedId === linkedBankId && questions.some((q) => q.id === linkedQuestionId);
  useEffect(() => {
    if (linkedQuestionId && linkedQuestionAvailable) {
      setSelectedQuestionIds([linkedQuestionId]);
      document.getElementById(`question-${linkedQuestionId}`)?.scrollIntoView?.({ block: 'center' });
    }
  }, [linkedQuestionId, linkedQuestionAvailable]);
  const contextQuestions = selectedQuestions.length ? selectedQuestions : questions;
  useRegisterPageContext({
    kind: 'bank', title: selectedBank?.name ?? '题库', route: '/banks', bankId: selectedBank?.id,
    selectedIds: selectedQuestionIds, truncated: contextQuestions.length > 20,
    markdown: selectedBank ? contextQuestions.slice(0, 20).map((q) =>
      `题目 #${q.id}\n${questionsToMarkdown([{ ...q, answer: undefined, analysis: undefined }])}`).join('\n\n')
      : (banksQuery.data ?? []).slice(0, 20).map((b) => `题库 #${b.id}：${b.name}`).join('\n')
  }, !editor);

  return (
    <main className="page route-workspace route-workspace--bank">
      <PageHeading onCreate={() => setCreateVisible(true)} bank={selectedBank} onImported={invalidate} />
      <div className="route-workspace__body bank-workspace">
        <aside className="local-explorer local-explorer--bank">
          <div className="local-explorer__header">
            <h2>我的题库</h2>
            <Button type="text" icon={<RefreshCw size={15} />} onClick={() => void banksQuery.refetch()} aria-label="刷新题库" />
          </div>
          <div className="local-explorer__list">
            {banksQuery.isLoading ? <Spin /> : banksQuery.data?.length ? (
              <div className="bank-list">
                {banksQuery.data.map((bank) => {
                  const isListRenaming = renamingId === bank.id && renameSurface === 'list';
                  return (
                    <div
                      key={bank.id}
                      className={`bank-item ${selectedId === bank.id ? 'selected' : ''}${isListRenaming ? ' is-renaming' : ''}`}
                      onClick={() => { if (!isListRenaming) setSelectedId(bank.id); }}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(event) => {
                        if (isListRenaming) return;
                        if (event.key === 'Enter') setSelectedId(bank.id);
                        // 重命名键可在设置 → 常规 → 快捷键改绑（默认 F2）
                        if (matchesAny(event, useUiStore.getState().shortcutConfig.bankRename)) beginRename(bank, 'list', event);
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        {isListRenaming ? (
                          <Input
                            ref={listRenameInputRef}
                            size="small"
                            className="bank-rename-input"
                            value={renameDraft}
                            disabled={renameMutation.isPending}
                            onClick={(event) => event.stopPropagation()}
                            onChange={setRenameDraft}
                            onBlur={() => commitRename(bank, 'list')}
                            onPressEnter={(event) => {
                              event.preventDefault();
                              commitRename(bank, 'list');
                            }}
                            onKeyDown={(event) => {
                              event.stopPropagation();
                              if (event.key === 'Escape') {
                                event.preventDefault();
                                cancelRename();
                              }
                            }}
                            aria-label="重命名题库"
                          />
                        ) : (
                          <div
                            className="bank-item-title bank-item-title-editable"
                            title="双击重命名"
                            onDoubleClick={(event) => beginRename(bank, 'list', event)}
                          >
                            {bank.name}
                          </div>
                        )}
                        <div className="bank-item-meta">{bank.questionCount ?? 0} 道题 · 双击名称可改名</div>
                      </div>
                      <Space size={2}>
                        <Popconfirm title="删除这个题库？" content="题库中的题目和答题记录也会删除。" onOk={() => deleteMutation.mutate(bank.id)}>
                          <Button type="text" status="danger" size="mini" icon={<Trash2 size={14} />} onClick={(event) => event.stopPropagation()} aria-label={`删除${bank.name}`} />
                        </Popconfirm>
                      </Space>
                    </div>
                  );
                })}
              </div>
            ) : <Empty description="还没有题库" />}
          </div>
        </aside>
        <section className="route-workspace__content bank-content">
          <div className="content-context-header">
            <div className="content-context-header__identity">
              {selectedBank && renamingId === selectedBank.id && renameSurface === 'header' ? (
                <Input
                  ref={headerRenameInputRef}
                  size="default"
                  className="bank-rename-input bank-rename-input-header"
                  value={renameDraft}
                  disabled={renameMutation.isPending}
                  onChange={setRenameDraft}
                  onBlur={() => commitRename(selectedBank, 'header')}
                  onPressEnter={(event) => {
                    event.preventDefault();
                    commitRename(selectedBank, 'header');
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      cancelRename();
                    }
                  }}
                  aria-label="重命名当前题库"
                />
              ) : (
                <h2
                  className={selectedBank ? 'bank-panel-title bank-item-title-editable' : undefined}
                  title={selectedBank ? '双击重命名' : undefined}
                  onDoubleClick={(event) => {
                    if (selectedBank) beginRename(selectedBank, 'header', event);
                  }}
                >
                  {selectedBank?.name ?? '选择题库'}
                </h2>
              )}
              {selectedBank && <Text type="secondary" className="content-context-header__hint route-workspace__sr-only">支持单选、多选、填空、判断和解答题，重复导入会自动跳过。双击标题可改名。</Text>}
            </div>
            {selectedBank && <Space wrap className="content-context-header__actions">
              <ExportActions count={selectedQuestions.length} document={() => questionExportDocument(`${selectedBank.name} · 题库`, selectedQuestions)} />
              <Button icon={<Plus size={15} />} onClick={() => setEditor({})}>新建题目</Button>
              <Button type="primary" onClick={() => navigate(selectedQuestionIds.length ? `/quiz?bankId=${selectedBank.id}&questionIds=${selectedQuestionIds.join(',')}&from=bank` : `/quiz?bankId=${selectedBank.id}`)}>开始练习</Button>
            </Space>}
          </div>
          <div className="bank-question-body">
            {questionsQuery.isLoading ? <Spin /> : questions.length ? (
              <div className="question-list">
                <div className="selection-toolbar">
                  <Checkbox checked={allSelected} indeterminate={selectedQuestionIds.length > 0 && !allSelected} onChange={(checked) => setSelectedQuestionIds(checked ? questions.map((question) => question.id) : [])}>全选当前题库</Checkbox>
                </div>
                {questions.map((question) => (
                  <div id={`question-${question.id}`} className={`dense-content-row question-row ${selectedQuestionIds.includes(question.id) ? 'is-export-selected' : ''}`} key={question.id}>
                    <div className="selection-line question-row-top">
                      <Checkbox
                        aria-label={`选择题目：${question.title || question.stem}`}
                        checked={selectedQuestionIds.includes(question.id)}
                        onChange={(checked) => setSelectedQuestionIds((ids) => checked ? [...ids, question.id] : ids.filter((id) => id !== question.id))}
                      >
                        <span className="route-workspace__sr-only">{`选择题目：${question.title || question.stem}`}</span>
                      </Checkbox>
                      <div className="question-row-main">
                        {question.title && <h3 className="question-title">{question.title}</h3>}
                        <MarkdownContent className="question-stem" value={question.stem} />
                      </div>
                      <div className="question-row-actions">
                        {question.type !== 'essay' && !question.answer?.trim() && <Tag>待补答案</Tag>}
                        <Tag color={questionTypeColor(question.type)}>{questionTypeLabel(question.type)}</Tag>
                        <Button type="text" size="small" icon={<Edit3 size={14} />} aria-label="编辑题目"
                          onClick={() => setEditor({ question })}>编辑</Button>
                        <Popconfirm title="删除这道题？" onOk={() => deleteQuestionMutation.mutate(question.id)}>
                          <Button type="text" status="danger" size="small" icon={<Trash2 size={14} />} aria-label="删除题目" />
                        </Popconfirm>
                      </div>
                    </div>
                    <div className="question-options">{question.options.map((option) => <div className="question-option" key={option.key}><strong>{option.key}.</strong><MarkdownContent inline value={option.text} /></div>)}</div>
                    {question.chapter && <Text type="secondary">章节：{question.chapter}</Text>}
                  </div>
                ))}
              </div>
            ) : <div className="empty-state"><div><BookOpenText size={30} /><p>导入 Markdown 题库后，题目会显示在这里。</p></div></div>}
          </div>
        </section>
      </div>
      <Modal title="新建题库" visible={createVisible} onCancel={() => setCreateVisible(false)} onOk={() => { if (!newName.trim()) { Message.warning('请输入题库名称'); return; } createMutation.mutate(); }} confirmLoading={createMutation.isPending} autoFocus={false}>
        <Input autoFocus placeholder="例如：Java 基础" value={newName} onChange={setNewName} onPressEnter={() => { if (newName.trim()) createMutation.mutate(); }} />
      </Modal>
      {selectedId && editor && <QuestionEditorModal bankId={selectedId} question={editor.question} onClose={() => setEditor(undefined)} onSaved={onQuestionSaved} />}
    </main>
  );
}
