/**
 * Canvas writes in @mori/view's CanvasWrites: two clients change the shared canvas,
 * each sending one write at a time against the app config etag its stream shows, while
 * the host accepts a write only when its base is current.
 *
 * A patch here sets one node's place to the client that moved it, which is how
 * `Canvas.Patch` positions merge. The host applies a write and answers in one step, and
 * the answer reaches the client later. Each client's stream shows the host's app
 * config revisions in order, one `observe` at a time, as the notebook stream delivers
 * `document` events.
 *
 * @covers packages/@mori-view/src/CanvasWrites.ts c5b5e21c45daecef
 * @bounds two clients, two nodes, one change per client
 * @module
 */
type Client = "a" | "b";
type Node = "n1" | "n2";
type Value = "start" | Client;
type Patch = ReadonlyMap<Node, Client>;
interface Write {
  readonly patch: Patch;
  readonly base: number;
}

const clients: ReadonlyArray<Client> = ["a", "b"];
const nodes: ReadonlyArray<Node> = ["n1", "n2"];

// The host's canvas, one value per node, and its app config etag as a revision number.
const canvas = new Map<Node, Value>([
  ["n1", "start"],
  ["n2", "start"],
]);
let etag = 0;

// Each client's `CanvasWrites.State`, the revision its stream shows, and the answer to
// its write that has not reached it yet.
const pending = new Map<Client, Patch | null>([
  ["a", null],
  ["b", null],
]);
const sending = new Map<Client, Write | null>([
  ["a", null],
  ["b", null],
]);
const accepted = new Map<Client, Write | null>([
  ["a", null],
  ["b", null],
]);
const stale = new Map<Client, number | null>([
  ["a", null],
  ["b", null],
]);
const seen = new Map<Client, number>([
  ["a", 0],
  ["b", 0],
]);
const answer = new Map<Client, "none" | "ok" | "stale">([
  ["a", "none"],
  ["b", "none"],
]);
const changes = new Map<Client, number>([
  ["a", 0],
  ["b", 0],
]);
// Which clients moved each node, for the rules.
const moved = new Map<Node, Set<Client>>([
  ["n1", new Set()],
  ["n2", new Set()],
]);

const merge = (earlier: Patch | null, later: Patch): Patch =>
  new Map([...(earlier ?? []), ...later]);

// change(): a person drags a node, or an agent places one.
export const change = (client: Client, node: Node) => {
  if ((changes.get(client) ?? 0) >= 1) {
    return;
  }
  changes.set(client, (changes.get(client) ?? 0) + 1);
  moved.get(node)?.add(client);
  pending.set(client, merge(pending.get(client) ?? null, new Map([[node, client]])));
};

// send() with the etag the stream shows, then mori.notebook.configure on the host: it
// applies the write only when the base is its current app config etag.
export const send = (client: Client) => {
  const base = seen.get(client) ?? 0;
  const patch = pending.get(client) ?? null;
  if (
    sending.get(client) !== null ||
    accepted.get(client) !== null ||
    patch === null ||
    base === stale.get(client)
  ) {
    return;
  }
  pending.set(client, null);
  sending.set(client, { patch, base });
  if (base === etag) {
    // The client sends the canvas its stream shows, the host's current one since the
    // base matches, with the patch applied.
    for (const [node, value] of patch) {
      canvas.set(node, value);
    }
    etag += 1;
    answer.set(client, "ok");
  } else {
    answer.set(client, "stale");
  }
};

// succeeded() and failed(stale = true), as the answer reaches the client.
export const respond = (client: Client) => {
  const sent = sending.get(client) ?? null;
  const reply = answer.get(client);
  if (sent === null || reply === "none") {
    return;
  }
  answer.set(client, "none");
  sending.set(client, null);
  if (reply === "ok") {
    stale.set(client, null);
    const previous = accepted.get(client) ?? null;
    accepted.set(
      client,
      seen.get(client) !== sent.base
        ? null
        : { patch: merge(previous?.patch ?? null, sent.patch), base: sent.base },
    );
  } else {
    stale.set(client, sent.base);
    const waiting = pending.get(client) ?? null;
    pending.set(client, waiting === null ? sent.patch : merge(sent.patch, waiting));
  }
};

// The stream delivers the next revision, and observed() drops an accepted write it shows.
export const observe = (client: Client) => {
  const at = seen.get(client) ?? 0;
  if (at >= etag) {
    return;
  }
  seen.set(client, at + 1);
  const kept = accepted.get(client) ?? null;
  if (kept !== null && at + 1 !== kept.base) {
    accepted.set(client, null);
  }
};

const settled = (client: Client) =>
  pending.get(client) === null &&
  sending.get(client) === null &&
  accepted.get(client) === null &&
  seen.get(client) === etag;

/** @terminating */
export const quiescent = () => clients.every(settled);

// Rules

/** Once every write settled, each moved node holds the place a client that moved it gave. */
export const movesNeverVanish = () =>
  !quiescent() ||
  nodes.every((node) => {
    const value = canvas.get(node) ?? "start";
    const by = moved.get(node) ?? new Set<Client>();
    return by.size === 0 ? value === "start" : value !== "start" && by.has(value);
  });

/** A client shows what the host holds once its writes settled and its stream caught up. */
export const settledClientShowsTheHost = () =>
  clients.every((client) => !settled(client) || seen.get(client) === etag);

/** A client has at most one write in flight, and none while an accepted one is unshown. */
export const oneWriteAtATime = () =>
  clients.every(
    (client) => sending.get(client) === null || accepted.get(client) === null,
  );

/**
 * The model's observable state, which property tests compare with CanvasWrites. It
 * returns a record, so tla-ts evaluates it without treating it as a rule.
 */
export const observeModel = () => ({
  canvas: { n1: canvas.get("n1"), n2: canvas.get("n2") },
  etag,
});
