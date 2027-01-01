import { describe, expect, it } from 'vitest';
import { buildStandaloneHtml, markdownToHtml, noteExportDocument, questionExportDocument, safeFileName } from './export';
import type { NotePage, Question } from './types';

Object.defineProperty(SVGElement.prototype, 'getBBox', {
  configurable: true,
  value: () => ({ x: 0, y: 0, width: 120, height: 24 })
});
Object.defineProperty(SVGElement.prototype, 'getComputedTextLength', {
  configurable: true,
  value: () => 80
});

describe('export documents', () => {
  it('按题库导入字段导出 JSON，保留空答案、分组和原文，排除错题统计与数据库标识', () => {
    const fields = {
      type: 'multiple' as const, title: '分组一', stem: '选出正确的选项\n**多选**',
      options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }], answer: 'A,B',
      analysis: '解析 "引号" 与 \\ 反斜杠', difficulty: 4, tags: ['测试'], chapter: '第一章', groupId: 'g1', orderInGroup: 1
    };
    const wrong = { ...fields, id: 1, bankId: 2, wrongCount: 3, errorRate: 0.6, attemptCount: 5 };
    const fill = { type: 'fill' as const, stem: '填写 ____', options: [], answer: '' };
    const doc = questionExportDocument('错题本', [wrong, { ...fill, id: 2, bankId: 2 }]);
    expect(JSON.parse(JSON.stringify(doc.json))).toEqual({ questions: [fields, fill] });
  });

  it('serializes selected questions with answers and escapes HTML', async () => {
    const questions: Question[] = [{ id: 1, bankId: 1, type: 'single', stem: '<script>alert(1)</script>', options: [{ key: 'A', text: '安全' }], answer: 'A', analysis: '解析', chapter: '安全', tags: ['HTML'], difficulty: 2 }];
    const document = questionExportDocument('题库', questions);
    const html = await buildStandaloneHtml(document);
    expect(document.markdown).toContain('**答案：** A');
    expect(document.markdown).toContain('章节：安全；标签：HTML；难度：2');
    expect(html).toContain("default-src 'none'");
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
  });

  it('combines multiple note pages with headings', () => {
    const pages: NotePage[] = [
      { id: 1, notebookId: 1, title: '第一页', content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '内容一' }] }] } },
      { id: 2, notebookId: 1, title: '第二页', content: { type: 'doc', content: [{ type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: '内容二' }] }] } }
    ];
    const document = noteExportDocument('笔记', pages);
    expect(document.json).toEqual({ title: '笔记', pages });
    expect(document.markdown).toContain('## 第一页');
    expect(document.markdown).toContain('内容一');
    expect(document.markdown).toContain('## 第二页');
  });

  it('exports essay reference answers with advisory wording', () => {
    const essay: Question = { id: 2, bankId: 1, type: 'essay', stem: '说明设计', options: [], answer: '参考方案' };
    const document = questionExportDocument('解答题', [essay]);
    expect(document.markdown).toContain('题型：解答');
    expect(document.markdown).toContain('**参考答案：** 参考方案');
  });

  it('renders lists and code without introducing scripts', async () => {
    const html = await markdownToHtml('- item\n\n```js\nconst x = "<tag>";\n```');
    expect(html).toContain('<ul>');
    expect(html).toContain('&lt;tag&gt;');
  });

  it('renders math and mermaid instead of exporting their Markdown source', async () => {
    const html = await buildStandaloneHtml({ title: '渲染测试', markdown: '$$x^2$$\n\n```mermaid\ngraph TD; A-->B\n```' });
    expect(html).toContain('class="katex"');
    expect(html).toContain('<math');
    expect(html).not.toContain('class="katex-html"');
    expect(html).toContain('class="markdown-mermaid"');
    expect(html).toContain('<svg');
    expect(html).not.toContain('```mermaid');
  });

  it('normalizes invalid filename characters', () => {
    expect(safeFileName('题库: A/B?')).toBe('题库- A-B-');
  });
});
