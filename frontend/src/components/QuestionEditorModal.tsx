import { useState } from 'react';
import { Button, Form, Input, InputNumber, Message, Modal, Select } from '@arco-design/web-react';
import { Plus, X } from 'lucide-react';
import { post, put } from '../lib/api';
import { friendlyMessage } from '../lib/errors';
import { normalizeTrueFalse, QUESTION_TYPE_LABELS } from '../lib/quiz';
import type { Question, QuestionOption, QuestionType } from '../lib/types';
import { useRegisterPageContext } from '../hooks/useRegisterPageContext';

interface QuestionEditorModalProps {
  bankId: number;
  question?: Question;
  onClose: () => void;
  onSaved: (saved: Question) => void;
}

function emptyOptions(): QuestionOption[] {
  return [{ key: 'A', text: '' }, { key: 'B', text: '' }];
}

function nextOptionKey(options: QuestionOption[]): string {
  const keys = new Set(options.map(({ key }) => key.trim().toUpperCase()));
  const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  const freeLetter = letters.find((key) => !keys.has(key));
  if (freeLetter && !options.every(({ key }) => /^\d+$/.test(key))) return freeLetter;
  let number = 1;
  while (keys.has(String(number))) number++;
  return String(number);
}

function ChoiceFields({ options, onChange }: { options: QuestionOption[]; onChange: (next: QuestionOption[]) => void }): JSX.Element {
  const update = (index: number, patch: Partial<QuestionOption>) => {
    onChange(options.map((option, i) => i === index ? { ...option, ...patch } : option));
  };

  // 只在空白选项中接受整组粘贴。已有选项始终按原结构编辑，不按换行或编号重新切分。
  const pasteOptions = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (options.some((option) => option.text)) return;
    const rows = event.clipboardData.getData('text/plain').trim().split(/\r?\n/);
    if (rows.length < 2) return;
    const parsed: QuestionOption[] = [];
    for (const row of rows) {
      const match = row.match(/^\s*([A-Za-z0-9]+)[.)、]\s*(.+)$/);
      if (!match) return;
      parsed.push({ key: match[1].toUpperCase(), text: match[2] });
    }
    event.preventDefault();
    onChange(parsed);
  };

  return <div className="question-editor-options">
    {options.map((option, index) => (
      <div className="question-editor-option" key={index}>
        <Input aria-label={`选项 ${index + 1} 编号`} value={option.key} onChange={(key) => update(index, { key })} />
        <Input.TextArea aria-label={`选项 ${index + 1} 内容`} value={option.text}
          placeholder={index === 0 && options.every((item) => !item.text) ? '选项内容，也可粘贴多行 A. 内容、B. 内容' : '选项内容'}
          onPaste={index === 0 ? pasteOptions : undefined}
          onChange={(text) => update(index, { text })} autoSize={{ minRows: 1, maxRows: 6 }} />
        <Button type="text" icon={<X size={15} />} disabled={options.length <= 2}
          aria-label={`移除选项 ${index + 1}`} onClick={() => onChange(options.filter((_, i) => i !== index))} />
      </div>
    ))}
    <Button type="text" size="small" icon={<Plus size={14} />}
      onClick={() => onChange([...options, { key: nextOptionKey(options), text: '' }])}>添加选项</Button>
  </div>;
}

function draftFor(question?: Question) {
  return {
    type: question?.type ?? 'single',
    title: question?.title ?? '',
    stem: question?.stem ?? '',
    options: question?.options ?? emptyOptions(),
    answer: question?.answer ?? '',
    analysis: question?.analysis ?? '',
    chapter: question?.chapter ?? '',
    tags: (question?.tags ?? []).join(', '),
    difficulty: question?.difficulty ?? 3
  };
}

type Draft = ReturnType<typeof draftFor>;

function isChoice(type: QuestionType): boolean {
  return type === 'single' || type === 'multiple';
}

function payloadFor(draft: Draft, question?: Question) {
  const { type, title, stem, options, answer, analysis, chapter, tags, difficulty } = draft;
  const values = {
    type,
    title: title.trim() || null,
    stem: stem.trim(),
    options: isChoice(type) ? options.map(({ key, text }) => ({ key: key.trim(), text })) : [],
    answer: isChoice(type) ? answer.trim().toUpperCase().replace(/[，、]/g, ',') : answer.trim(),
    analysis: analysis.trim(),
    chapter: chapter.trim() || null,
    tags: tags.split(/[,，]/).map((item) => item.trim()).filter(Boolean),
    difficulty
  };
  if (!question) return values;

  // PUT 合并字段。只发改动，避免补答案时重写含逗号的原标签或未设置的难度。
  const initial = draftFor(question);
  const keys = Object.keys(draft) as (keyof Draft)[];
  return Object.fromEntries(keys
    .filter((key) => draft[key] !== initial[key] || (type !== initial.type && (key === 'options' || key === 'answer')))
    .map((key) => [key, values[key]]));
}

export function QuestionEditorModal({ bankId, question, onClose, onSaved }: QuestionEditorModalProps): JSX.Element {
  const [draft, setDraft] = useState(() => draftFor(question));
  const [saving, setSaving] = useState(false);
  const { type, title, stem, options, answer, analysis, chapter, tags, difficulty } = draft;
  const update = (patch: Partial<Draft>) => setDraft((prev) => ({ ...prev, ...patch }));
  const optionText = isChoice(type) ? options.map((option) => `${option.key}. ${option.text}`).join('\n') : '';
  useRegisterPageContext({ kind: 'bank', title: question ? '编辑题目' : '新建题目', route: '/banks',
    bankId, questionId: question?.id, isDraft: true,
    markdown: `标题：${title}\n题面：${stem}\n\n${optionText}\n\n答案：${answer}\n\n解析：${analysis}\n\n章节：${chapter}\n标签：${tags}\n难度：${difficulty}`
  });

  const changeType = (next: QuestionType) => {
    update({
      type: next,
      options: isChoice(next) && !options.length ? emptyOptions() : options,
      answer: next === 'true_false' ? normalizeTrueFalse(answer) ?? '' : answer
    });
  };

  const save = async (): Promise<void> => {
    if (saving) return;
    if (!stem.trim()) { Message.warning('请填写题干'); return; }
    if (isChoice(type) && (options.length < 2 || options.some((option) => !option.key.trim() || !option.text.trim()))) {
      Message.warning('选择题至少需要两个选项，请填写每个选项的编号和内容');
      return;
    }
    if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 5) {
      Message.warning('难度必须是 1 到 5 的整数');
      return;
    }
    const payload = payloadFor(draft, question);
    if (!Object.keys(payload).length) { onClose(); return; }
    setSaving(true);
    try {
      const result = question
        ? await put<Question>(`/api/questions/${question.id}`, payload)
        : await post<Question>(`/api/banks/${bankId}/questions`, payload);
      onSaved(result);
      onClose();
      Message.success(question ? '题目已更新' : '题目已创建');
    } catch (error) {
      Message.error(friendlyMessage(error, '题目保存失败，请稍后重试'));
    } finally {
      setSaving(false);
    }
  };

  const exampleKeys = options.slice(0, type === 'single' ? 1 : 2).map(({ key }) => key).join(',');
  return (
    <Modal className="question-editor" title={question ? '编辑题目' : '新建题目'} visible
      okText="保存" onOk={() => void save()} onCancel={() => { if (!saving) onClose(); }}
      confirmLoading={saving} cancelButtonProps={{ disabled: saving }} autoFocus={false}>
      <Form layout="vertical" disabled={saving}>
        <div className="question-editor-heading">
          <Form.Item label="标题（可选）">
            <Input aria-label="标题" value={title} onChange={(title) => update({ title })} placeholder="给这道题起个名字" allowClear />
          </Form.Item>
          <Form.Item label="题型">
            <Select aria-label="题型" value={type} onChange={changeType}>
              {Object.entries(QUESTION_TYPE_LABELS).map(([key, label]) => (
                <Select.Option key={key} value={key}>{label}题</Select.Option>
              ))}
            </Select>
          </Form.Item>
        </div>
        <Form.Item label="题干" required>
          <Input.TextArea aria-label="题干" value={stem} onChange={(stem) => update({ stem })} autoSize={{ minRows: 2, maxRows: 6 }} />
        </Form.Item>
        {isChoice(type) && (
          <Form.Item label="选项" required>
            <ChoiceFields options={options} onChange={(options) => update({ options })} />
          </Form.Item>
        )}
        <Form.Item label={type === 'essay' ? '参考答案（可选）' : '标准答案（可选）'}>
          {type === 'true_false' ? (
            <Select aria-label="标准答案" value={normalizeTrueFalse(answer)} placeholder="暂不填写" allowClear
              onChange={(value) => update({ answer: value ?? '' })}>
              <Select.Option value="true">正确</Select.Option>
              <Select.Option value="false">错误</Select.Option>
            </Select>
          ) : isChoice(type) ? (
            <Input aria-label="标准答案" value={answer} onChange={(answer) => update({ answer })} allowClear
              placeholder={type === 'multiple' ? `用逗号分隔，例如 ${exampleKeys}` : `例如 ${exampleKeys}`} />
          ) : (
            <Input.TextArea aria-label={type === 'essay' ? '参考答案' : '标准答案'} value={answer} onChange={(answer) => update({ answer })}
              placeholder={type === 'essay' ? '可填写供 AI 辅助判题和学习者复核的参考答案' : '填写标准答案'}
              autoSize={{ minRows: type === 'essay' ? 3 : 1, maxRows: 10 }} />
          )}
          {type !== 'essay' && !answer.trim() && <div className="question-editor-hint">留空时只保存作答，不计对错。可稍后编辑补录。</div>}
        </Form.Item>
        <Form.Item label="解析">
          <Input.TextArea aria-label="解析" value={analysis} onChange={(analysis) => update({ analysis })} autoSize={{ minRows: 2, maxRows: 8 }} />
        </Form.Item>
        <div className="form-row">
          <Form.Item label="章节"><Input aria-label="章节" value={chapter} onChange={(chapter) => update({ chapter })} /></Form.Item>
          <Form.Item label="标签（逗号分隔）"><Input aria-label="标签" value={tags} onChange={(tags) => update({ tags })} /></Form.Item>
          <Form.Item label="难度">
            <InputNumber aria-label="难度" min={1} max={5} value={difficulty} onChange={(difficulty) => update({ difficulty })} />
          </Form.Item>
        </div>
      </Form>
    </Modal>
  );
}
