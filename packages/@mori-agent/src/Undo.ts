/**
 * The edit that puts back what an edit replaced.
 *
 * `notebook_edit` answers each change with its undo, in the shape the tool takes, so an
 * agent or the person it works for can take the change back, and no code, frame, or
 * setting is lost with it. The undo is worked out from the notebook as it was right
 * before the change.
 *
 * @module
 */
import type * as CellEdit from "@mori/clients/Edit";
import type * as Session from "@mori/clients/Session";
import * as Canvas from "@mori/protocol/Canvas";
import type { Change } from "@mori/protocol/Schemas";
import type { Schema } from "effect";

type State = Session.NotebookState;

/**
 * Undoes `changes`, which the host took as `sent`, in the notebook `state` shows.
 *
 * A deleted cell comes back with its id beside the cell it followed. A parameter comes
 * back as the code it was in, since a literal can lose its form with its value: `4` set
 * to `4.5` and back would read `4.0`. Code a host withholds cannot come back.
 */
export function cells(
  state: Pick<State, "cells" | "document">,
  changes: ReadonlyArray<CellEdit.Change>,
  sent: ReadonlyArray<Change>,
): ReadonlyArray<CellEdit.Change> {
  const order = state.document?.order ?? [];
  const reordered = changes.some((change) => change.kind === "set_order");
  const deleted = new Set(
    sent.flatMap((change): ReadonlyArray<string> =>
      change.kind === "delete_cell" ? [change.id] : [],
    ),
  );

  const undone = changes.flatMap((change, index): ReadonlyArray<CellEdit.Change> => {
    switch (change.kind) {
      case "create_cell": {
        const made = sent[index];
        return made?.kind === "create_cell"
          ? [{ kind: "delete_cell", id: made.cell.id }]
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
              },
            ];
      }
      case "set_parameter": {
        const was = state.cells.get(change.cell);
        return was === undefined || was.code === null
          ? []
          : [{ kind: "replace_cell", cell: { id: was.id, code: was.code } }];
      }
      default:
        return [];
    }
  });

  /** Whether the undone notebook holds a cell, so another one can go beside it. */
  const holds = (id: string) =>
    !deleted.has(id) || typeof state.cells.get(id)?.code === "string";
  const kept = order.find((id) => !deleted.has(id));
  const restored = order.flatMap((id, index): ReadonlyArray<CellEdit.Change> => {
    const was = state.cells.get(id);
    if (!deleted.has(id) || was === undefined || was.code === null) {
      return [];
    }
    const previous = order.slice(0, index).findLast(holds);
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
    ...(reordered ? [{ kind: "set_order" as const, order: order.filter(holds) }] : []),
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

/** Undoes setting and removing `keys` of an app config. */
export function appConfig(
  before: Readonly<Record<string, Schema.Json>>,
  keys: ReadonlyArray<string>,
) {
  const present = keys.filter((key) => Object.hasOwn(before, key));
  const absent = keys.filter((key) => !Object.hasOwn(before, key));
  return {
    ...(present.length > 0 && {
      set: Object.fromEntries(present.map((key) => [key, before[key] ?? null])),
    }),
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

/**
 * Undoes setting and unsetting `paths` of the values one configuration source holds, and
 * names the paths in `lost` that held a secret, which the host sends masked. Sending the
 * mask back keeps the new secret, so the undo leaves those out.
 */
export function configuration(
  before: Readonly<Record<string, Schema.Json>>,
  paths: ReadonlyArray<ReadonlyArray<string>>,
) {
  const held = paths.map((path) => {
    let value: Schema.Json | undefined = before;
    for (const key of path) {
      value = isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
    }
    return { path, value };
  });
  const lost = held.flatMap(({ path, value }) =>
    value !== undefined && masked(value) ? [path.join(".")] : [],
  );
  const set = held.flatMap(({ path, value }) =>
    value === undefined || masked(value) ? [] : [{ path, value }],
  );
  const unset = held.flatMap(({ path, value }) => (value === undefined ? [path] : []));
  return {
    undo: { ...(set.length > 0 && { set }), ...(unset.length > 0 && { unset }) },
    lost,
  };
}
