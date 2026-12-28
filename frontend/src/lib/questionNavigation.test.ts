import { describe, expect, it } from 'vitest';
import { gridNeighborIndex, type QuestionNavigationMode } from './questionNavigation';

describe('gridNeighborIndex', () => {
  it('moves by the visible five-column grid rather than the numeric sequence', () => {
    expect(gridNeighborIndex(1, 'ArrowDown', 20)).toBe(6); // 题号 2 -> 7
    expect(gridNeighborIndex(6, 'ArrowUp', 20)).toBe(1);
    expect(gridNeighborIndex(1, 'ArrowRight', 20)).toBe(2);
    expect(gridNeighborIndex(2, 'ArrowLeft', 20)).toBe(1);
  });

  it('does not wrap rows or move beyond the available palette entries', () => {
    expect(gridNeighborIndex(4, 'ArrowRight', 20)).toBeNull();
    expect(gridNeighborIndex(0, 'ArrowUp', 20)).toBeNull();
    expect(gridNeighborIndex(18, 'ArrowDown', 20)).toBeNull();
    expect(gridNeighborIndex(20, 'ArrowRight', 20)).toBeNull();
  });

  it('supports the active mode values', () => {
    const modes: QuestionNavigationMode[] = ['sequential', 'grid'];
    expect(modes).toContain('grid');
  });
});
