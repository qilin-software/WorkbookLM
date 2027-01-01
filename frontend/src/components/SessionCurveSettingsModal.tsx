import { useEffect, useState } from 'react';
import { Button, InputNumber, Modal, Radio, Space, Switch, Tag, Typography } from '@arco-design/web-react';
import { RotateCcw } from 'lucide-react';
import {
  DEFAULT_QUIZ_CURVE_CONFIG,
  DEFAULT_SESSION_CURVE_CONFIG,
  SESSION_CURVE_PRESETS,
  normalizeSessionCurveConfig,
  readSessionCurveConfig,
  writeSessionCurveConfig
} from '../lib/sessionCurve';
import type { SessionCurveConfig, SessionCurveScope } from '../lib/sessionCurve';

export interface SessionCurveSettingsModalProps {
  visible: boolean;
  onClose: () => void;
  scope?: SessionCurveScope;
  /** 当前已选条目数，用于预估出场规模 */
  itemCount?: number;
  /** 保存成功后回调（弹窗内已写入 localStorage） */
  onSaved?: (config: SessionCurveConfig) => void;
}

/** 一行「说明 + 控件」的通用布局，与设置页会话曲线卡片风格一致。 */
function SettingRow({ title, description, children }: { title: string; description: string; children: React.ReactNode }): JSX.Element {
  return (
    <div className="session-curve-row">
      <div style={{ minWidth: 0 }}>
        <Typography.Text bold>{title}</Typography.Text>
        <br />
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>{description}</Typography.Text>
      </div>
      <div style={{ flexShrink: 0 }}>{children}</div>
    </div>
  );
}

/** 会话内记忆曲线设置。各模式只在新建练习时使用保存的偏好。 */
export function SessionCurveSettingsModal({ visible, onClose, itemCount, onSaved, scope = 'memorize' }: SessionCurveSettingsModalProps): JSX.Element {
  const quiz = scope === 'quiz';
  const defaults = quiz ? DEFAULT_QUIZ_CURVE_CONFIG : DEFAULT_SESSION_CURVE_CONFIG;
  const enableLabel = quiz ? '启用循环刷题与错题重现' : '启用循环背诵';
  const [draft, setDraft] = useState<SessionCurveConfig>(() => readSessionCurveConfig(scope));
  // 每次打开都重新读取，避免其他入口（设置页）修改后展示陈旧值
  useEffect(() => { if (visible) setDraft(readSessionCurveConfig(scope)); }, [visible, scope]);

  const update = (partial: Partial<SessionCurveConfig>): void => setDraft((current) => normalizeSessionCurveConfig({ ...current, ...partial }));
  const save = (): void => {
    writeSessionCurveConfig(draft, scope);
    onSaved?.(draft);
    onClose();
  };

  const loops = draft.enabled ? draft.loops : 1;

  return (
    <Modal
      title={quiz ? '刷题记忆曲线设置' : '背诵记忆曲线设置'}
      visible={visible}
      onCancel={onClose}
      autoFocus={false}
      className="session-curve-modal"
      footer={[
        <Button key="reset" icon={<RotateCcw size={14} />} style={{ marginRight: 'auto' }} onClick={() => setDraft({ ...defaults })}>恢复默认</Button>,
        <Button key="cancel" onClick={onClose}>取消</Button>,
        <Button key="save" type="primary" onClick={save}>保存</Button>
      ]}
    >
      <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>
        {quiz ? '仅对新开始的刷题练习生效。继续练习或重新开始时，沿用原来的设置。' : '背题和背知识点共用这套设置，从下次开始背诵时生效。'}
        这些选项不会更改跨天复习方案。
      </Typography.Text>
      <Space wrap style={{ marginBottom: 12 }}>
        {SESSION_CURVE_PRESETS.map((preset) => {
          const active = (Object.keys(preset.config) as Array<keyof SessionCurveConfig>).every((key) => preset.config[key] === draft[key]);
          return (
            <Button key={preset.key} size="small" type={active ? 'primary' : 'secondary'} aria-pressed={active} onClick={() => setDraft({ ...preset.config })} title={preset.description}>
              {preset.name}
            </Button>
          );
        })}
      </Space>
      <SettingRow title={enableLabel} description="关闭后按所选顺序只练一轮，答错也不重复。">
        <Switch aria-label={enableLabel} checked={draft.enabled} onChange={(checked) => update({ enabled: checked })} />
      </SettingRow>
      <SettingRow title="循环轮数" description="每轮按所选清单练习一遍，额外重现另计。">
        <InputNumber aria-label="循环轮数" value={draft.loops} onChange={(value) => value != null && update({ loops: value })} min={1} max={10} disabled={!draft.enabled} style={{ width: 120 }} suffix="轮" />
      </SettingRow>
      <SettingRow title="错题重复策略" description="选择本轮答错的题目何时再出现。">
        <Radio.Group type="button" size="small" value={draft.strategy} onChange={(value) => update({ strategy: value as SessionCurveConfig['strategy'] })} disabled={!draft.enabled}>
          <Radio value="group">组末复习</Radio>
          <Radio value="tail">本轮末尾</Radio>
          <Radio value="gap">延迟重现</Radio>
        </Radio.Group>
      </SettingRow>
      {draft.strategy === 'group' && (
        <SettingRow title="每组题数" description="每练完一组，集中复习这一组的错题。">
          <InputNumber aria-label="每组题数" value={draft.groupSize} onChange={(value) => value != null && update({ groupSize: value })} min={2} max={100} disabled={!draft.enabled} style={{ width: 120 }} suffix="题/组" />
        </SettingRow>
      )}
      {draft.strategy === 'gap' && (
        <SettingRow title="重现间隔" description="答错后隔几题再练。本轮剩余题目不足时，在轮末重现。">
          <InputNumber aria-label="重现间隔" value={draft.gap} onChange={(value) => value != null && update({ gap: value })} min={1} max={50} disabled={!draft.enabled} style={{ width: 120 }} suffix="题" />
        </SettingRow>
      )}
      <SettingRow title="额外重复上限" description="每题在所有轮次中合计最多额外练几次。填 0 表示不限次数。">
        <InputNumber aria-label="额外重复上限" value={draft.maxRepeats} onChange={(value) => value != null && update({ maxRepeats: value })} min={0} max={999} disabled={!draft.enabled} style={{ width: 120 }} suffix="次" />
      </SettingRow>
      <SettingRow title="过关连对次数" description="连续答对指定次数才过关。未达到时，本轮会再练这道题。">
        <InputNumber aria-label="过关连对次数" value={draft.passStreak} onChange={(value) => value != null && update({ passStreak: value })} min={1} max={10} disabled={!draft.enabled} style={{ width: 120 }} suffix="次" />
      </SettingRow>
      <SettingRow title="过关后跳过后续轮次" description="开启后，后面的轮次会跳过已过关的题。">
        <Switch aria-label="过关后跳过后续轮次" checked={draft.skipPassed} onChange={(checked) => update({ skipPassed: checked })} disabled={!draft.enabled || loops <= 1} />
      </SettingRow>
      <SettingRow title="下一轮出场顺序" description="选择「错题优先」时，上一轮最后一次仍答错的题会排在前面。">
        <Radio.Group type="button" size="small" value={draft.nextRoundOrder} onChange={(value) => update({ nextRoundOrder: value as SessionCurveConfig['nextRoundOrder'] })} disabled={!draft.enabled || draft.loops <= 1}>
          <Radio value="original">保持原序</Radio>
          <Radio value="wrongFirst">错题优先</Radio>
          <Radio value="random">随机</Radio>
        </Radio.Group>
      </SettingRow>
      {itemCount ? (
        <div style={{ marginTop: 8 }}>
          <Tag color="arcoblue">{itemCount} {quiz ? '题' : '项'} × {loops} 轮 = {itemCount * loops} 次</Tag>
          {draft.enabled && <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {draft.skipPassed && loops > 1 ? ' 实际次数会随重现或跳过调整。' : ' 额外重现另计。'}
          </Typography.Text>}
        </div>
      ) : null}
    </Modal>
  );
}
