import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Editor, EditorContent } from '@tiptap/react';
import { notebookExtensions } from './editorExtensions';
import { EditorToolbar } from './EditorToolbar';
import type { CommandContext } from './commandCatalog';

vi.mock('../../lib/attachments', () => ({
  attachmentContentUrl: () => Promise.resolve('about:blank')
}));

const editors: Editor[] = [];

beforeAll(() => {
  const emptyRects = (): DOMRectList => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getClientRects ??= emptyRects;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
  Element.prototype.getClientRects ??= emptyRects;
  window.scrollBy = () => {};
});

afterEach(() => {
  cleanup();
  editors.splice(0).forEach((editor) => editor.destroy());
  vi.restoreAllMocks();
});

function mountWithToolbar(content: string | Record<string, unknown>): Editor {
  const editor = new Editor({ extensions: notebookExtensions(), content });
  editors.push(editor);
  const commandContext: CommandContext = {
    chain: () => editor.chain().focus(),
    pickFiles: () => {},
    addVideo: () => {},
    insertBlock: () => {}
  };
  render(
    <>
      <EditorToolbar
        editor={editor}
        commandContext={commandContext}
        outlineOpen={false}
        onToggleOutline={() => {}}
        findOpen={false}
        onToggleFind={() => {}}
      />
      <EditorContent editor={editor} />
    </>
  );
  act(() => { editor.view.focus(); });
  return editor;
}

describe('笔记本编辑器对齐与居中', () => {
  it('工具栏可对段落和标题设置居中、右对齐和左对齐，并同步按钮按下状态', () => {
    const editor = mountWithToolbar('<h1>章节标题</h1><p>正文内容</p>');
    const toolbar = screen.getByRole('toolbar', { name: '编辑器工具栏' });
    const leftBtn = within(toolbar).getByRole('button', { name: '左对齐' });
    const centerBtn = within(toolbar).getByRole('button', { name: '居中' });
    const rightBtn = within(toolbar).getByRole('button', { name: '右对齐' });

    act(() => { editor.commands.setTextSelection(2); });
    expect(leftBtn).toHaveAttribute('aria-pressed', 'true');
    expect(centerBtn).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(centerBtn);
    expect(editor.state.doc.child(0).attrs.textAlign).toBe('center');
    expect(editor.getHTML()).toContain('data-text-align="center"');
    expect(editor.getHTML()).toContain('text-align: center');
    expect(centerBtn).toHaveAttribute('aria-pressed', 'true');

    // 光标移到正文段落，独立设置右对齐
    act(() => { editor.commands.setTextSelection(8); });
    expect(leftBtn).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(rightBtn);
    expect(editor.state.doc.child(1).attrs.textAlign).toBe('right');
    expect(rightBtn).toHaveAttribute('aria-pressed', 'true');

    // 切回左对齐后恢复为默认（不输出多余 style/data 属性）
    fireEvent.click(leftBtn);
    expect(editor.state.doc.child(1).attrs.textAlign).toBeNull();
    expect(editor.getHTML()).toContain('<p>正文内容</p>');
  });

  it('跨多块选区一次居中并在一步撤销中整体还原', () => {
    const editor = mountWithToolbar('<h2>小节</h2><p>第一段</p><p>第二段</p>');
    const before = editor.getJSON();
    act(() => { editor.commands.selectAll(); });

    const toolbar = screen.getByRole('toolbar', { name: '编辑器工具栏' });
    fireEvent.click(within(toolbar).getByRole('button', { name: '居中' }));
    expect(editor.state.doc.child(0).attrs.textAlign).toBe('center');
    expect(editor.state.doc.child(1).attrs.textAlign).toBe('center');
    expect(editor.state.doc.child(2).attrs.textAlign).toBe('center');

    act(() => { editor.commands.undo(); });
    expect(editor.getJSON()).toEqual(before);
  });

  it('HTML 往返保留居中与右对齐样式', () => {
    const editor = mountWithToolbar('<h2 style="text-align: center">居中标题</h2><p style="text-align: right">右对齐段落</p>');
    expect(editor.state.doc.child(0).attrs.textAlign).toBe('center');
    expect(editor.state.doc.child(1).attrs.textAlign).toBe('right');
  });

  it('选中图片预览块时，顶部工具栏居中按钮同步作用于图片块', () => {
    const editor = mountWithToolbar({
      type: 'doc',
      content: [
        {
          type: 'fileBlock',
          attrs: {
            attachmentId: 42,
            fileName: 'diagram.png',
            mimeType: 'image/png',
            fileSize: 2048,
            view: 'preview',
            width: 50,
            align: 'left'
          }
        }
      ]
    });
    act(() => { editor.commands.setNodeSelection(0); });

    const toolbar = screen.getByRole('toolbar', { name: '编辑器工具栏' });
    const centerBtn = within(toolbar).getByRole('button', { name: '居中' });
    expect(centerBtn).not.toBeDisabled();

    fireEvent.click(centerBtn);
    expect(editor.state.doc.child(0).attrs.align).toBe('center');
    expect(document.querySelector('.file-image-figure')).toHaveClass('align-center');
    expect(centerBtn).toHaveAttribute('aria-pressed', 'true');
  });

  it('在代码块内时禁用对齐按钮', () => {
    const editor = mountWithToolbar('<pre><code>const x = 1;</code></pre>');
    act(() => { editor.commands.setTextSelection(2); });
    const toolbar = screen.getByRole('toolbar', { name: '编辑器工具栏' });
    expect(within(toolbar).getByRole('button', { name: '居中' })).toBeDisabled();
    expect(within(toolbar).getByRole('button', { name: '左对齐' })).toBeDisabled();
  });
});
