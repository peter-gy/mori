/**
 * An agent that adds a cell beside another, loses the answer, and sends the same edit
 * again, while its stream trails the host and a person moves or deletes the cell.
 *
 * The agent chooses the cell's id, so both edits name the same cell. The planner places
 * the cell in the order it sees, unless the cell is there. The client goes on with an edit
 * that the host refuses as stale where the document already is what the edit asks for.
 *
 * `rest` is the shipped function, called as `Client.edit` calls it.
 *
 * @covers packages/@mori-clients/src/internal/already.ts d00b0f46bbf6d924
 * @covers packages/@mori-clients/src/Edit.ts#compile a54f7e0f0779078e
 * @covers packages/@mori-agent/src/Handlers.ts#applyCells a455b5e59b0e43b6
 * @bounds one new cell, sent twice, and one change by a person
 * @omits an agent that leaves the id out, whose second edit makes a second cell, as the
 *   tool's input says
 * @mutation choosesAnotherId addedOnce the id comes from the agent, so a repeated edit names the cell the first one made
 * @mutation placesItAgain staysWhereItIs a cell that is there keeps its place
 * @mutation refusesWhatIsThere repeatSucceeds the planner leaves a cell that is there to the host and the client
 * @mutation takesNoRest repeatSucceeds the client goes on with an edit that is there already
 * @module
 */
import type { Change } from "@mori/protocol/Schemas";
import { rest } from "../../@mori-clients/src/internal/already.ts";

const variant = "none" as
  | "none"
  | "choosesAnotherId"
  | "placesItAgain"
  | "refusesWhatIsThere"
  | "takesNoRest";

/** Every order the host had, oldest first, as cell ids. The last one is current. */
let orders: ReadonlyArray<ReadonlyArray<string>> = [["price", "tax"]];
/** How many of them the agent's stream has shown. */
let delivered = 1;
let personActed = false;

/** How often the agent sent the edit, and the one on its way. */
let sends = 0;
let sent: ReadonlyArray<Change> = [];

/** What the stream had shown when the edit was planned, and when one lost its place. */
let plannedAt = 0;
let displacedAt = 0;

let movedIt = false;
let refusedForNothing = false;

const current = () => orders.at(-1) ?? [];
const onShow = () => orders[delivered - 1] ?? [];
const etagOf = (order: ReadonlyArray<string>) => order.join();
const isNew = (id: string) => id.startsWith("made");
const config = {
  column: null,
  disabled: false,
  hide_code: false,
  expand_output: false,
};

// A person drags the new cell to the top, or deletes it.
export const personMoves = () => {
  if (!personActed && current().some(isNew)) {
    personActed = true;
    orders = [...orders, ["made", ...current().filter((id) => !isNew(id))]];
  }
};
export const personDeletes = () => {
  if (!personActed && current().some(isNew)) {
    personActed = true;
    orders = [...orders, current().filter((id) => !isNew(id))];
  }
};

export const deliver = () => {
  if (delivered < orders.length) {
    delivered += 1;
  }
};

// CellEdit.plan for a create_cell after `price`.
export const send = () => {
  if (sends === 2 || sent.length > 0 || delivered <= displacedAt) {
    return;
  }
  sends += 1;
  plannedAt = delivered;
  const id = variant === "choosesAnotherId" && sends === 2 ? "made-2" : "made";
  const isThere = onShow().includes(id);
  if (isThere && variant === "refusesWhatIsThere") {
    refusedForNothing = refusedForNothing || !personActed;
    return;
  }
  const others = onShow().filter((each) => each !== id);
  const at = others.indexOf("price") + 1;
  const create: Change = {
    kind: "create_cell",
    cell: { id, code: "1", name: "_", config: {} },
  };
  sent =
    isThere && variant !== "placesItAgain"
      ? [create]
      : [
          create,
          {
            kind: "set_order",
            base_etag: etagOf(onShow()),
            order: [...others.slice(0, at), id, ...others.slice(at)],
          },
        ];
};

/** Document.apply: the first of `changes` that the document refuses, or -1. */
const staleIn = (changes: ReadonlyArray<Change>) =>
  changes.findIndex((change) => {
    switch (change.kind) {
      case "create_cell":
        return current().includes(change.cell.id);
      case "replace_cell":
        return !current().includes(change.cell.id);
      case "set_order":
        return change.base_etag !== etagOf(current());
      default:
        return false;
    }
  });

/** Document.apply: the order after `changes`, where a new cell goes last. */
const orderAfter = (changes: ReadonlyArray<Change>): ReadonlyArray<string> => {
  const placed = changes.find((change) => change.kind === "set_order");
  const created = changes.flatMap((change): ReadonlyArray<string> =>
    change.kind === "create_cell" ? [change.cell.id] : [],
  );
  return placed?.order ?? [...current(), ...created];
};

// The host takes the edit, or the client goes on with what is left of it.
export const take = () => {
  if (sent.length === 0) {
    return;
  }
  const stale = staleIn(sent);
  if (stale < 0) {
    const order = orderAfter(sent);
    const place = current().findIndex(isNew);
    movedIt = movedIt || (place >= 0 && order[place] !== current()[place]);
    if (etagOf(order) !== etagOf(current())) {
      orders = [...orders, order];
    }
    sent = [];
    return;
  }
  const change = sent[stale];
  const id = change?.kind === "create_cell" ? change.cell.id : "";
  const left = rest(sent, {
    index: stale,
    cell: current().includes(id)
      ? { id, code: "1", name: "_", config, etag: id }
      : null,
    document: {
      order: current(),
      order_etag: etagOf(current()),
      app_config: {},
      app_config_etag: "",
    },
  });
  if (left === null || variant === "takesNoRest") {
    if (change?.kind === "set_order") {
      // `applyCells` places the cell again once the stream shows the order that moved on.
      sends -= 1;
      displacedAt = plannedAt;
    } else {
      refusedForNothing = refusedForNothing || !personActed;
    }
    sent = [];
    return;
  }
  sent = left.request;
};

// Rules

/** An edit that is sent twice adds its cell once. */
export const addedOnce = () => current().filter(isNew).length <= 1;

/** A cell that is there stays where it is, wherever someone put it since. */
export const staysWhereItIs = () => !movedIt;

/** The second edit succeeds while nobody else changed anything. */
export const repeatSucceeds = () => !refusedForNothing;

export const stops = () => {
  if (sent.length === 0) {
    process.exit();
  }
};
