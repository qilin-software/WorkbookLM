import { Extension, type Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';

export const TEXT_ALIGNS = ['left', 'center', 'right'] as const;
export type TextAlign = typeof TEXT_ALIGNS[number];

export const TEXT_ALIGN_LABELS: Record<TextAlign, string> = {
  left: '左对齐',
  center: '居中',
  right: '右对齐'
};

const TEXT_ALIGN_TYPES = ['paragraph', 'heading'] as const;

export function isTextAlign(value: unknown): value is TextAlign {
  return typeof value === 'string' && (TEXT_ALIGNS as readonly string[]).includes(value);
}

export function normalizeTextAlign(value: unknown): TextAlign {
  return value === 'center' || value === 'right' ? value : 'left';
}

function isAlignableTextNode(node: ProseMirrorNode): boolean {
  return (TEXT_ALIGN_TYPES as readonly string[]).includes(node.type.name);
}

function isAlignableImageNode(node: ProseMirrorNode): boolean {
  return (
    node.type.name === 'fileBlock'
    && typeof node.attrs.mimeType === 'string'
    && node.attrs.mimeType.startsWith('image/')
    && node.attrs.view === 'preview'
  );
}

function collectSelectionAligns(editor: Editor): TextAlign[] {
  const { from, to } = editor.state.selection;
  const aligns: TextAlign[] = [];
  editor.state.doc.nodesBetween(from, to, (node) => {
    if (isAlignableTextNode(node)) {
      aligns.push(normalizeTextAlign(node.attrs.textAlign));
      return false;
    }
    if (isAlignableImageNode(node)) {
      aligns.push(normalizeTextAlign(node.attrs.align));
      return false;
    }
    return true;
  });
  return aligns;
}

/** 选区中所有可对齐块（段落、标题、图片预览块）拥有同一对齐方式时返回该值，否则返回 null。 */
export function activeTextAlign(editor: Editor): TextAlign | null {
  const aligns = collectSelectionAligns(editor);
  if (aligns.length === 0) return null;
  const first = aligns[0];
  return aligns.every((value) => value === first) ? first : null;
}

export function canSetTextAlign(editor: Editor): boolean {
  return collectSelectionAligns(editor).length > 0;
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    textAlign: {
      setTextAlign: (align: TextAlign) => ReturnType;
      unsetTextAlign: () => ReturnType;
    };
  }
}

export const TextAlignExtension = Extension.create({
  name: 'textAlign',
  addGlobalAttributes() {
    return [
      {
        types: [...TEXT_ALIGN_TYPES],
        attributes: {
          textAlign: {
            default: null,
            parseHTML: (element) => {
              const raw = element.style.textAlign || element.getAttribute('data-text-align');
              return raw === 'center' || raw === 'right' ? raw : null;
            },
            renderHTML: (attributes) => {
              const align = attributes.textAlign;
              if (align !== 'center' && align !== 'right') return {};
              return { style: `text-align: ${align}`, 'data-text-align': align };
            }
          }
        }
      }
    ];
  },
  addCommands() {
    return {
      setTextAlign: (align) => ({ state, tr, dispatch }) => {
        if (!isTextAlign(align)) return false;
        const { from, to } = state.selection;
        let found = false;
        let changed = false;

        state.doc.nodesBetween(from, to, (node, pos) => {
          if (isAlignableTextNode(node)) {
            found = true;
            const nextValue = align === 'left' ? null : align;
            if ((node.attrs.textAlign ?? null) !== nextValue) {
              tr.setNodeMarkup(pos, undefined, { ...node.attrs, textAlign: nextValue });
              changed = true;
            }
            return false;
          }
          if (isAlignableImageNode(node)) {
            found = true;
            if (normalizeTextAlign(node.attrs.align) !== align) {
              tr.setNodeMarkup(pos, undefined, { ...node.attrs, align });
              changed = true;
            }
            return false;
          }
          return true;
        });

        if (changed && dispatch) dispatch(tr);
        return found;
      },
      unsetTextAlign: () => ({ commands }) => commands.setTextAlign('left')
    };
  },
  addKeyboardShortcuts() {
    return {
      'Mod-Shift-l': () => this.editor.commands.setTextAlign('left'),
      'Mod-Shift-e': () => this.editor.commands.setTextAlign('center'),
      'Mod-Shift-r': () => this.editor.commands.setTextAlign('right')
    };
  }
});
