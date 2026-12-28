import { describeAccelerators, matchesAny, type ShortcutConfig } from './shortcuts';

export const optionActions = ['quizOption1', 'quizOption2', 'quizOption3', 'quizOption4', 'quizOption5', 'quizOption6', 'quizOption7', 'quizOption8', 'quizOption9'] as const;
const directions = ['Up', 'Down', 'Left', 'Right'] as const;
type GridScope = 'quiz' | 'memorize' | 'point';

export function gridDirection(event: KeyboardEvent, config: ShortcutConfig, scope: GridScope): GridDirection | null {
  for (const direction of directions) {
    if (matchesAny(event, config[`${scope}Grid${direction}`])) return `Arrow${direction}`;
  }
  return null;
}

export function gridHints(config: ShortcutConfig, scope: GridScope, omitRight = false): string[] {
  const labels = ['上', '下', '左', '右'];
  return directions.flatMap((direction, i) => {
    if (omitRight && direction === 'Right') return [];
    const keys = config[`${scope}Grid${direction}`];
    return keys.length ? [`${describeAccelerators(keys, '/')} 向${labels[i]}`] : [];
  });
}

export type GridDirection = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';

const PALETTE_COLUMNS = 5;

/** 左右按队列顺序跨行、跨轮；上下按每轮重新起行的实际列移动。 */
export function gridNeighborIndex(index: number, direction: GridDirection, itemCount: number, entries?: readonly { round: number }[]): number | null {
  if (!Number.isInteger(index) || index < 0 || index >= itemCount) return null;
  if (direction === 'ArrowLeft') return index > 0 ? index - 1 : null;
  if (direction === 'ArrowRight') return index + 1 < itemCount ? index + 1 : null;

  const rows: number[] = [];
  for (let i = 0; i < itemCount; i++) {
    if (i === 0 || i - rows[rows.length - 1] === PALETTE_COLUMNS || (entries && entries[i].round !== entries[i - 1].round)) {
      rows.push(i);
    }
  }
  const row = rows.findIndex((_, i) => (rows[i + 1] ?? itemCount) > index);
  const targetRow = row + (direction === 'ArrowUp' ? -1 : 1);
  if (targetRow < 0 || targetRow >= rows.length) return null;
  const target = rows[targetRow] + (index - rows[row]);
  return target < (rows[targetRow + 1] ?? itemCount) ? target : null;
}
