/**
 * Lays out timed events in one day column so overlapping ones sit side by
 * side. Events that overlap, directly or through others, form a cluster;
 * each takes the leftmost column free at its start, and every event in a
 * cluster gets the cluster's column count as its width divisor, then
 * stretches right over the columns no overlapping event uses (`span`).
 */

export interface Span {
  /** Minutes from the column's top (local midnight). */
  top: number;
  bottom: number;
}

export interface Placed<T> {
  item: T;
  column: number;
  columns: number;
  /** How many columns it covers, from `column` (at least 1). */
  span: number;
}

export function layoutDay<T extends Span>(items: readonly T[]): Placed<T>[] {
  const sorted = [...items].sort((a, b) => a.top - b.top || b.bottom - a.bottom);
  const out: Placed<T>[] = [];
  let cluster: Placed<T>[] = [];
  let columnEnds: number[] = [];
  let clusterEnd = -Infinity;

  const close = () => {
    for (const placed of cluster) {
      placed.columns = columnEnds.length;
      const blocked = cluster
        .filter((o) => o !== placed && o.column > placed.column && o.item.top < placed.item.bottom && placed.item.top < o.item.bottom)
        .map((o) => o.column);
      placed.span = (blocked.length ? Math.min(...blocked) : columnEnds.length) - placed.column;
    }
    cluster = [];
    columnEnds = [];
  };

  for (const item of sorted) {
    if (item.top >= clusterEnd) close();
    let column = columnEnds.findIndex((end) => end <= item.top);
    if (column === -1) {
      column = columnEnds.length;
      columnEnds.push(item.bottom);
    } else {
      columnEnds[column] = item.bottom;
    }
    const placed = { item, column, columns: 1, span: 1 };
    cluster.push(placed);
    out.push(placed);
    clusterEnd = Math.max(clusterEnd, item.bottom);
  }
  close();
  return out;
}
