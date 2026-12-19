/**
 * Lays out timed events in one day column so overlapping ones sit side by
 * side. Events that overlap, directly or through others, form a cluster;
 * each takes the leftmost column free at its start, and every event in a
 * cluster gets the cluster's column count as its width divisor.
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
}

export function layoutDay<T extends Span>(items: readonly T[]): Placed<T>[] {
  const sorted = [...items].sort((a, b) => a.top - b.top || b.bottom - a.bottom);
  const out: Placed<T>[] = [];
  let cluster: Placed<T>[] = [];
  let columnEnds: number[] = [];
  let clusterEnd = -Infinity;

  const close = () => {
    for (const placed of cluster) placed.columns = columnEnds.length;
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
    const placed = { item, column, columns: 1 };
    cluster.push(placed);
    out.push(placed);
    clusterEnd = Math.max(clusterEnd, item.bottom);
  }
  close();
  return out;
}
