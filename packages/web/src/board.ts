import type { Task } from './types';

/**
 * Where a dropped card goes, as core's moveTask `position`: its index among its own project's
 * cards in the target column (each project has its own tasks.md), not counting the card itself.
 * `beforeId` is the card it was dropped on top of; none means the end of the column.
 */
export function dropPosition(columnCards: Task[], dragged: Task, beforeId: string | null): number | undefined {
  if (!beforeId) return undefined;
  const others = columnCards.filter((t) => t.id !== dragged.id);
  const at = others.findIndex((t) => t.id === beforeId);
  if (at < 0) return undefined;
  return others.slice(0, at).filter((t) => t.project === dragged.project).length;
}

/** The board after the move, shown right away while the server catches up. */
export function moveLocally(tasks: Task[], dragged: Task, column: string, beforeId: string | null): Task[] {
  const rest = tasks.filter((t) => t.id !== dragged.id);
  const moved = { ...dragged, column };
  const at = beforeId ? rest.findIndex((t) => t.id === beforeId) : -1;
  if (at >= 0) return [...rest.slice(0, at), moved, ...rest.slice(at)];
  // End of the column: after its last card, or at the end when the column is empty.
  const lastInCol = rest.map((t) => t.column.toLowerCase()).lastIndexOf(column.toLowerCase());
  return lastInCol >= 0 ? [...rest.slice(0, lastInCol + 1), moved, ...rest.slice(lastInCol + 1)] : [...rest, moved];
}

export const sameColumn = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
