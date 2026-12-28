import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { NodeViewProps } from '@tiptap/react';

vi.mock('../../lib/attachments', () => ({
  attachmentContentUrl: (id: number) => Promise.resolve(`mock://attachment/${id}`)
}));

vi.mock('@tiptap/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tiptap/react')>();
  return {
    ...actual,
    NodeViewWrapper: (props: { className?: string; children?: React.ReactNode }) => (
      <div className={props.className}>{props.children}</div>
    )
  };
});

import { FileBlockNode } from './FileBlock';

function renderBlock(attrOverrides: Record<string, unknown> = {}): { updateAttributes: ReturnType<typeof vi.fn> } {
  const updateAttributes = vi.fn();
  const node = {
    attrs: {
      attachmentId: 1,
      fileName: 'photo.png',
      mimeType: 'image/png',
      fileSize: 1024,
      view: 'preview',
      width: 50,
      align: 'left',
      ...attrOverrides
    }
  };
  const props = {
    node,
    updateAttributes,
    selected: false,
    view: undefined,
    getPos: () => 0
  } as unknown as NodeViewProps;
  render(<FileBlockNode {...props} />);
  return { updateAttributes };
}

describe('FileBlock 图片块对齐', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('图片工具栏位于图片区域之外，不遮挡缩小后的图片内容', () => {
    renderBlock({ width: 30 });
    const toolbar = document.querySelector('.file-image-toolbar');
    expect(toolbar).not.toBeNull();
    expect(toolbar?.closest('.file-image-figure')).toBeNull();
    expect(toolbar?.parentElement).toHaveClass('file-image-stage', 'align-left');
    expect(toolbar?.parentElement?.querySelector('.file-image-figure')).not.toBeNull();
    expect(screen.getByText('图片')).toBeInTheDocument();
  });
  it('未设置对齐时默认左对齐且不带 align-center/align-right 类', () => {
    renderBlock({ align: undefined });
    const figure = document.querySelector('.file-image-figure');
    expect(figure).not.toBeNull();
    expect(figure?.className).not.toMatch(/align-center|align-right/);
    expect(screen.getByRole('button', { name: '左对齐' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('点击居中与右对齐按钮分别更新 align 属性', () => {
    const { updateAttributes } = renderBlock({ align: 'left' });
    fireEvent.click(screen.getByRole('button', { name: '居中' }));
    expect(updateAttributes).toHaveBeenCalledWith({ align: 'center' });

    fireEvent.click(screen.getByRole('button', { name: '右对齐' }));
    expect(updateAttributes).toHaveBeenCalledWith({ align: 'right' });
  });

  it('align 为 center 或 right 时应用对应样式类并高亮按钮', () => {
    const { unmount } = render(
      <FileBlockNode
        {...({
          node: {
            attrs: {
              attachmentId: 1,
              fileName: 'photo.png',
              mimeType: 'image/png',
              fileSize: 1024,
              view: 'preview',
              width: 50,
              align: 'center'
            }
          },
          updateAttributes: vi.fn(),
          selected: false,
          view: undefined,
          getPos: () => 0
        } as unknown as NodeViewProps)}
      />
    );
    expect(document.querySelector('.file-image-figure')).toHaveClass('align-center');
    expect(document.querySelector('.file-image-stage')).toHaveClass('align-center');
    expect(screen.getByRole('button', { name: '居中' })).toHaveAttribute('aria-pressed', 'true');
    unmount();

    renderBlock({ align: 'right' });
    expect(document.querySelector('.file-image-figure')).toHaveClass('align-right');
    expect(document.querySelector('.file-image-stage')).toHaveClass('align-right');
    expect(screen.getByRole('button', { name: '右对齐' })).toHaveAttribute('aria-pressed', 'true');
  });
});
