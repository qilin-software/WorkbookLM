import { describe, expect, it } from 'vitest';
import { defaultShortcutConfig } from './shortcuts';
import { gridDirection, gridNeighborIndex } from './questionNavigation';

describe('gridNeighborIndex', () => {
  it('moves by the visible five-column grid rather than the numeric sequence', () => {
    expect(gridNeighborIndex(1, 'ArrowDown', 20)).toBe(6); // 题号 2 -> 7
    expect(gridNeighborIndex(6, 'ArrowUp', 20)).toBe(1);
    expect(gridNeighborIndex(1, 'ArrowRight', 20)).toBe(2);
    expect(gridNeighborIndex(2, 'ArrowLeft', 20)).toBe(1);
  });

  it('左右可以换行，上下保持同列，首尾不循环', () => {
    expect(gridNeighborIndex(14, 'ArrowRight', 30)).toBe(15);
    expect(gridNeighborIndex(15, 'ArrowLeft', 30)).toBe(14);
    expect(gridNeighborIndex(14, 'ArrowUp', 30)).toBe(9);
    expect(gridNeighborIndex(14, 'ArrowDown', 30)).toBe(19);
    expect(gridNeighborIndex(0, 'ArrowLeft', 30)).toBeNull();
    expect(gridNeighborIndex(29, 'ArrowRight', 30)).toBeNull();
    expect(gridNeighborIndex(4, 'ArrowDown', 7)).toBeNull();
  });

  it('不足一行的轮次也能左右跨轮，上下跳转不计空格', () => {
    const entries = [0, 0, 0, 1, 1, 1].map(round => ({ round }));
    expect(gridNeighborIndex(2, 'ArrowRight', 6, entries)).toBe(3);
    expect(gridNeighborIndex(3, 'ArrowLeft', 6, entries)).toBe(2);
    expect(gridNeighborIndex(1, 'ArrowDown', 6, entries)).toBe(4);
    expect(gridNeighborIndex(4, 'ArrowUp', 6, entries)).toBe(1);
  });

  it('honors remapped and cleared directions independently in each session', () => {
    const config = defaultShortcutConfig();
    config.quizGridDown = ['Ctrl+D'];
    const down = new KeyboardEvent('keydown', { key: 'ArrowDown' });
    const custom = new KeyboardEvent('keydown', { key: 'd', ctrlKey: true });
    expect(gridDirection(down, config, 'quiz')).toBeNull();
    expect(gridDirection(down, config, 'memorize')).toBe('ArrowDown');
    expect(gridDirection(custom, config, 'quiz')).toBe('ArrowDown');
    config.quizGridDown = [];
    expect(gridDirection(custom, config, 'quiz')).toBeNull();
  });
});
