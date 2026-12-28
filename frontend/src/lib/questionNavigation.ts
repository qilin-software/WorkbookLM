export type QuestionNavigationMode = 'sequential' | 'grid';
export type GridDirection = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';

const PALETTE_COLUMNS = 5;

/** Returns the adjacent item index in the visible five-column question palette. */
export function gridNeighborIndex(index: number, direction: GridDirection, itemCount: number): number | null {
  if (!Number.isInteger(index) || index < 0 || index >= itemCount) return null;
  const row = Math.floor(index / PALETTE_COLUMNS);
  const column = index % PALETTE_COLUMNS;
  let nextIndex: number;
  switch (direction) {
    case 'ArrowUp':
      if (row === 0) return null;
      nextIndex = index - PALETTE_COLUMNS;
      break;
    case 'ArrowDown':
      nextIndex = index + PALETTE_COLUMNS;
      break;
    case 'ArrowLeft':
      if (column === 0) return null;
      nextIndex = index - 1;
      break;
    case 'ArrowRight':
      if (column === PALETTE_COLUMNS - 1) return null;
      nextIndex = index + 1;
      break;
  }
  return nextIndex < itemCount ? nextIndex : null;
}
