/**
 * The edit that puts back what an edit replaced.
 *
 * `notebook_edit` answers each change with its undo, in the shape the tool takes, so an
 * agent or the person it works for can take the change back, and no code, frame, or
 * setting is lost with it. The undo is worked out from the notebook as it was right
 * before the change, and names what the change left there: a cell's or the order's
 * `base_etag`, or a `base` of everything else. The undo is refused once that changed, so
 * it never takes back what someone did since.
 *
 * @module
 */
import type * as CellEdit from "@mori/clients/Edit";
import type * as Session from "@mori/clients/Session";
import * as Canvas from "@mori/protocol/Canvas";
import type { Change } from "@mori/protocol/Schemas";
import type { Schema } from "effect";
import type * as Revisions from "./internal/revisions.ts";

type State = Session.NotebookState;

/** The cells whose code the host withheld and `sent` replaced, so nothing gives it back. */
export const withheld = (
  state: Pick<State, "cells">,
  sent: ReadonlyArray<Change>,
): ReadonlyArray<string> =>
  sent.flatMap((change) => {
    const id =
      change.kind === "delete_cell"
        ? change.id
        : change.kind === "replace_cell"
          ? change.cell.id
          : undefined;
    return id !== undefined && state.cells.get(id)?.code === null ? [id] : [];
  });

/**
 * Undoes `changes`, which the host took as `sent` and answered with `response`, in the
 * notebook `state` showed before.
 *
 * A deleted cell comes back with its id beside the cell it followed. A parameter comes
 * back as the code it was in, since a literal can lose its form with its value: `4` set
 * to `4.5` and back would read `4.0`. Code a host withholds cannot come back, and
 * {@link withheld} names those cells.
 */
export function cells(
  state: Pick<State, "cells" | "document">,
  changes: ReadonlyArray<CellEdit.Change>,
  sent: ReadonlyArray<Change>,
  response: Revisions.Response,
): ReadonlyArray<CellEdit.Change> {
  const order = state.document?.order ?? [];
  const reordered = changes.some((change) => change.kind === "set_order");
  const deleted = new Set(
    sent.flatMap((change): ReadonlyArray<string> =>
      change.kind === "delete_cell" ? [change.id] : [],
    ),
  );
  /** What the edit left of a cell, which its undo replaces and nothing newer. */
  const left = (id: string) => {
    const etag = response.cells[id]?.etag;
    return etag === undefined ? {} : { base_etag: etag };
  };

  const undone = changes.flatMap((change, index): ReadonlyArray<CellEdit.Change> => {
    switch (change.kind) {
      case "create_cell": {
        const made = sent[index];
        return made?.kind === "create_cell"
          ? [{ kind: "delete_cell", id: made.cell.id, ...left(made.cell.id) }]
          : [];
      }
      case "replace_cell": {
        const was = state.cells.get(change.cell.id);
        return was === undefined
          ? []
          : [
              {
                kind: "replace_cell",
                cell: {
                  id: was.id,
                  ...(change.cell.code !== undefined &&
                    was.code !== null && { code: was.code }),
                  ...(change.cell.name !== undefined && { name: was.name }),
                  ...(change.cell.config !== undefined && { config: was.config }),
                },
                ...left(was.id),
              },
            ];
      }
      case "set_parameter": {
        const was = state.cells.get(change.cell);
        return was === undefined || was.code === null
          ? []
          : [
              {
                kind: "replace_cell",
                cell: { id: was.id, code: was.code },
                ...left(was.id),
              },
            ];
      }
      default:
        return [];
    }
  });

  const gone = (id: string) => deleted.has(id) && state.cells.get(id)?.code === null;
  const kept = order.find((id) => !deleted.has(id));
  const restored = order.flatMap((id, index): ReadonlyArray<CellEdit.Change> => {
    const was = state.cells.get(id);
    if (!deleted.has(id) || was === undefined || was.code === null) {
      return [];
    }
    const previous = order.slice(0, index).findLast((earlier) => !gone(earlier));
    const cell = { id, code: was.code, name: was.name, config: was.config };
    if (previous !== undefined && !reordered) {
      return [{ kind: "create_cell", cell, after: previous }];
    }
    return kept !== undefined && !reordered
      ? [{ kind: "create_cell", cell, before: kept }]
      : [{ kind: "create_cell", cell }];
  });

  return [
    ...undone,
    ...restored,
    ...(reordered
      ? [
          {
            kind: "set_order" as const,
            order: order.filter((id) => !gone(id)),
            base_etag: response.document.order_etag,
          },
        ]
      : []),
  ];
}

/**
 * Undoes `patch` on the canvas it was applied to.
 *
 * A frame the patch removed comes back after the others, since a patch gives no order and
 * replacing the frames that followed it would undo what someone else did to them.
 */
export function canvas(before: Canvas.Canvas, patch: Canvas.Patch): Canvas.Patch {
  const { positions = {}, frames = [], remove_frames: removed = [] } = patch;
  const touched = new Set([...frames.map((frame) => frame.id), ...removed]);
  const earlier = before.frames.filter((frame) => touched.has(frame.id));
  const known = new Set(earlier.map((frame) => frame.id));
  const added = [...touched].filter((id) => !known.has(id));
  const places = [
    ...Object.keys(positions),
    ...removed.map(Canvas.nodeOf).filter((node) => !Object.hasOwn(positions, node)),
  ];
  const placeOf = (node: string) =>
    Object.hasOwn(before.positions, node) ? (before.positions[node] ?? null) : null;
  return {
    ...(patch.arrangement !== undefined && { arrangement: before.arrangement }),
    ...(places.length > 0 && {
      positions: Object.fromEntries(places.map((node) => [node, placeOf(node)])),
    }),
    ...(earlier.length > 0 && { frames: earlier }),
    ...(added.length > 0 && { remove_frames: added }),
  };
}

/** What `values` holds under `keys`, leaving out the keys it lacks. */
export const held = (
  values: Readonly<Record<string, Schema.Json>>,
  keys: ReadonlyArray<string>,
): Schema.JsonObject =>
  Object.fromEntries(
    keys.flatMap((key) =>
      Object.hasOwn(values, key) ? [[key, values[key] ?? null]] : [],
    ),
  );

/** Undoes setting and removing `keys` of an app config. */
export function appConfig(
  before: Readonly<Record<string, Schema.Json>>,
  keys: ReadonlyArray<string>,
) {
  const set = held(before, keys);
  const absent = keys.filter((key) => !Object.hasOwn(before, key));
  return {
    ...(Object.keys(set).length > 0 && { set }),
    ...(absent.length > 0 && { remove: absent }),
  };
}

const isObject = (value: Schema.Json | undefined): value is Schema.JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What marimo sends in place of a secret. */
const mask = "********";

const masked = (value: Schema.Json): boolean =>
  value === mask ||
  (Array.isArray(value)
    ? value.some(masked)
    : isObject(value) && Object.values(value).some(masked));

const at = (
  values: Readonly<Record<string, Schema.Json>>,
  paths: ReadonlyArray<ReadonlyArray<string>>,
) =>
  paths.map((path) => {
    let value: Schema.Json | undefined = values;
    for (const key of path) {
      value = isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
    }
    return { path, value };
  });

/** What `values` holds at each of `paths`, null where it holds nothing. */
export const configured = (
  values: Readonly<Record<string, Schema.Json>>,
  paths: ReadonlyArray<ReadonlyArray<string>>,
) => at(values, paths).map(({ value }) => value ?? null);

/**
 * Undoes setting and unsetting `paths` of the values one configuration source holds, and
 * names the paths in `lost` that held a secret, which the host sends masked. Sending the
 * mask back keeps the new secret, so the undo leaves those out.
 */
export function configuration(
  before: Readonly<Record<string, Schema.Json>>,
  paths: ReadonlyArray<ReadonlyArray<string>>,
) {
  const found = at(before, paths);
  const lost = found.flatMap(({ path, value }) =>
    value !== undefined && masked(value) ? [path.join(".")] : [],
  );
  const set = found.flatMap(({ path, value }) =>
    value === undefined || masked(value) ? [] : [{ path, value }],
  );
  const unset = found.flatMap(({ path, value }) => (value === undefined ? [path] : []));
  return {
    undo: { ...(set.length > 0 && { set }), ...(unset.length > 0 && { unset }) },
    lost,
  };
}
