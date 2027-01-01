import { useEffect, useRef, useState } from 'react';
import { Button, Modal, Space, Typography } from '@arco-design/web-react';

export interface QuestionNumberJumpDialogProps {
  visible: boolean;
  unit?: '题号' | '序号';
  maxQuestionNumber: number;
  onJump: (index: number) => void;
  onClose: () => void;
}

export function QuestionNumberJumpDialog({ visible, unit = '题号', maxQuestionNumber, onJump, onClose }: QuestionNumberJumpDialogProps): JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null);
  const [questionNumber, setQuestionNumber] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (visible) {
      setQuestionNumber('');
      setError('');
    }
  }, [visible]);

  const jump = (): void => {
    const parsedNumber = Number(questionNumber);
    if (!questionNumber.trim() || !Number.isInteger(parsedNumber) || parsedNumber < 1 || parsedNumber > maxQuestionNumber) {
      setError(`请输入 1 到 ${maxQuestionNumber} 之间的${unit}`);
      return;
    }
    onJump(parsedNumber - 1);
    onClose();
  };

  return (
    <Modal
      visible={visible}
      title={`跳转到${unit}`}
      onCancel={onClose}
      footer={null}
      autoFocus={false}
      focusLock
      afterOpen={() => { inputRef.current?.focus(); inputRef.current?.select(); }}
      style={{ width: 360 }}
    >
      <Space direction="vertical" style={{ width: '100%' }}>
        <Typography.Text type="secondary">输入当前{unit}跳转（1–{maxQuestionNumber}）</Typography.Text>
        <input
          ref={inputRef}
          aria-label={unit}
          type="number"
          className="arco-input arco-input-size-default question-jump-dialog__input"
          value={questionNumber}
          min={1}
          max={maxQuestionNumber}
          step={1}
          inputMode="numeric"
          placeholder={`输入 1–${maxQuestionNumber}`}
          onChange={(event) => { setQuestionNumber(event.target.value); setError(''); }}
          onKeyDown={(event) => { if (event.key === 'Enter') jump(); }}
        />
        {error ? <Typography.Text type="error" role="alert">{error}</Typography.Text> : null}
        <div className="question-jump-dialog__actions">
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" onClick={jump}>跳转</Button>
        </div>
      </Space>
    </Modal>
  );
}
