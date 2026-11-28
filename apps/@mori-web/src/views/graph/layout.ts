/**
 * Places a notebook's cells in rows by dependency layer, roots at the top.
 *
 * Each layer is ordered by the mean position of the cells' parents in the layers
 * above, starting from document order, so edges cross less. Rows are centered on the
 * widest.
 *
 * @module
 */
import type * as Snapshot from "@mori/view/Snapshot";

/** A cell's box in graph units. */
interface Box {
  readonly id: string;
  readonly x: number;
  readonly y: number;
}

/** A dependency drawn from the bottom of its parent to the top of its child. */
interface Link {
  readonly from: string;
  readonly to: string;
  readonly names: ReadonlyArray<string>;
  readonly d: string;
  readonly tip: string;
}

export interface Layout {
  readonly boxes: ReadonlyMap<string, Box>;
  readonly links: ReadonlyArray<Link>;
  readonly width: number;
  readonly height: number;
}

export const nodeWidth = 200;
export const nodeHeight = 44;
const columnGap = 18;
const rowGap = 44;
const padding = 12;

/** How many nodes fit side by side in `width` pixels, between one and four. */
export const fit = (width: number) =>
  Math.max(
    1,
    Math.min(
      4,
      Math.floor((width - padding * 2 + columnGap) / (nodeWidth + columnGap)),
    ),
  );

type Position = Pick<Snapshot.Cell, "id" | "index" | "layer" | "parents">;
const geometry = new WeakMap<
  ReadonlyArray<Snapshot.Edge>,
  {
    cells: ReadonlyArray<Position>;
    widths: Map<number, Layout>;
  }
>();

export function layout(
  cells: ReadonlyArray<Snapshot.Cell>,
  edges: ReadonlyArray<Snapshot.Edge>,
  perRow = 4,
): Layout {
  let cached = geometry.get(edges);
  if (
    !cached ||
    cached.cells.length !== cells.length ||
    !cached.cells.every((previous, index) => {
      const cell = cells[index];
      return (
        cell?.id === previous.id &&
        cell.index === previous.index &&
        cell.layer === previous.layer &&
        cell.parents === previous.parents
      );
    })
  ) {
    cached = {
      cells: cells.map(({ id, index, layer, parents }) => ({
        id,
        index,
        layer,
        parents,
      })),
      widths: new Map(),
    };
    geometry.set(edges, cached);
  }
  const found = cached.widths.get(perRow);
  if (found) {
    return found;
  }
  const placed = place(cells, edges, perRow);
  cached.widths.set(perRow, placed);
  return placed;
}

function place(
  cells: ReadonlyArray<Snapshot.Cell>,
  edges: ReadonlyArray<Snapshot.Edge>,
  perRow: number,
): Layout {
  const rows: Array<Array<Snapshot.Cell>> = [];

  for (const cell of cells) {
    (rows[cell.layer] ??= []).push(cell);
  }

  const order = new Map<string, number>();
  const placed = rows.map((row) => row ?? []);

  for (const [depth, row] of placed.entries()) {
    if (depth > 0) {
      const weight = (cell: Snapshot.Cell) => {
        const known = cell.parents.flatMap((parent) => {
          const at = order.get(parent);

          return at === undefined ? [] : [at];
        });

        return known.length === 0
          ? cell.index
          : known.reduce((sum, at) => sum + at, 0) / known.length;
      };

      row.sort((a, b) => weight(a) - weight(b) || a.index - b.index);
    }

    for (const [at, cell] of row.entries()) {
      order.set(cell.id, at - (row.length - 1) / 2);
    }
  }

  // A layer wider than `perRow` wraps onto rows of its own, so a notebook with many
  // parameters fits its pane instead of scrolling sideways.
  const wrapped = placed.flatMap((row) =>
    row.length <= perRow
      ? [row]
      : Array.from({ length: Math.ceil(row.length / perRow) }, (_, at) =>
          row.slice(at * perRow, (at + 1) * perRow),
        ),
  );
  const widest = Math.max(1, ...wrapped.map((row) => row.length));
  const width = padding * 2 + widest * nodeWidth + (widest - 1) * columnGap;
  const height =
    padding * 2 +
    wrapped.length * nodeHeight +
    Math.max(0, wrapped.length - 1) * rowGap;
  const boxes = new Map<string, Box>();

  for (const [depth, row] of wrapped.entries()) {
    const rowWidth = row.length * nodeWidth + Math.max(0, row.length - 1) * columnGap;
    const left = (width - rowWidth) / 2;

    for (const [at, cell] of row.entries()) {
      boxes.set(cell.id, {
        id: cell.id,
        x: left + at * (nodeWidth + columnGap),
        y: padding + depth * (nodeHeight + rowGap),
      });
    }
  }

  const links = edges.flatMap((edge): ReadonlyArray<Link> => {
    const from = boxes.get(edge.from);
    const to = boxes.get(edge.to);

    if (from === undefined || to === undefined || edge.from === edge.to) {
      return [];
    }
    const x1 = from.x + nodeWidth / 2;
    const y1 = from.y + nodeHeight;
    const x2 = to.x + nodeWidth / 2;
    const y2 = to.y;
    const bend = Math.max(rowGap * 0.6, (y2 - y1) * 0.45);

    return [
      {
        from: edge.from,
        to: edge.to,
        names: edge.names,
        d: `M${x1} ${y1} C${x1} ${y1 + bend} ${x2} ${y2 - bend} ${x2} ${y2}`,
        tip: `M${x2 - 4} ${y2 - 7} L${x2} ${y2 - 2} L${x2 + 4} ${y2 - 7}`,
      },
    ];
  });

  return { boxes, links, width, height };
}
