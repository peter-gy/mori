/**
 * Canvas writes of two browsers and an agent to one layout file. The browsers write
 * through @mori/view's CanvasWrites and the gateway, each sending one write at a time
 * against the etag its view shows. The agent is a process of its own that reads and
 * writes the file with `LayoutFile.edit`.
 *
 * A patch here sets one node's place to the client that moved it, which is how
 * `Canvas.Patch` positions merge. A writer puts a whole canvas in place of the file, so
 * one that wrote over a revision it had not read would undo a move. `LayoutFile.write`
 * takes two steps, so any writer can act between them: it reads the file and compares
 * the etag, and then it replaces the file under the lock on its directory only while
 * the file is still the one it read. `Files.save` does the second in one step for every
 * process that takes the lock, which `FileSave.tla.ts` checks on its own. The gateway's
 * answer reaches the browser later, and each browser's view shows the file's revisions
 * in order, one `observe` at a time.
 *
 * A host that keeps the canvas in its app config checks the base and applies the write
 * at once, which is `send` and `commitByContent` with nothing between them. Its etag
 * names the content, so a write that changes nothing keeps it, where every write of a
 * file makes a new one. `reapply` is a person who applies a spec they did not change.
 *
 * @covers packages/@mori-view/src/CanvasWrites.ts b9941383623e420f
 * @covers packages/@mori-core/src/LayoutFile.ts b3612eeb50026001
 * @bounds two browsers, one agent, two nodes, one change per writer, which may change nothing in the first browser, the first browser and the agent on one node
 * @module
 */
type Client = "a" | "b";
type Node = "n1" | "n2";
type Mover = Client | "agent";
type Value = "start" | Mover;
type Patch = ReadonlyMap<Node, Client>;
interface Write {
  readonly patch: Patch;
  readonly base: number;
}

/** A whole canvas and the revision of the file it was built on. */
interface Staged {
  readonly canvas: ReadonlyMap<Node, Value>;
  readonly on: number;
}

const clients: ReadonlyArray<Client> = ["a", "b"];
const nodes: ReadonlyArray<Node> = ["n1", "n2"];

// The file's canvas, one value per node, and its etag as a revision number, since every
// write makes a new file and the etag names the file.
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
// The canvas the gateway is about to put in place of the revision it read for a client.
const staged = new Map<Client, Staged | null>([
  ["a", null],
  ["b", null],
]);
// `same` is an accepted write that kept the etag of its base.
const answer = new Map<Client, "none" | "ok" | "same" | "stale">([
  ["a", "none"],
  ["b", "none"],
]);

const changes = new Map<Client, number>([
  ["a", 0],
  ["b", 0],
]);
// The agent's one edit, which moves n1, and the canvas it is about to write.
let agent: "idle" | "reading" | "done" = "idle";
let agentStaged: Staged | null = null;
// Who moved each node, for the rules.
const moved = new Map<Node, Set<Mover>>([
  ["n1", new Set()],
  ["n2", new Set()],
]);

const merge = (earlier: Patch | null, later: Patch): Patch =>
  new Map([...(earlier ?? []), ...later]);

// change(): a person drags a node. The browsers move different ones, and the agent moves
// the same one as the first browser.
export const change = (client: Client) => {
  const node = client === "a" ? "n1" : "n2";
  if ((changes.get(client) ?? 0) >= 1) {
    return;
  }
  changes.set(client, (changes.get(client) ?? 0) + 1);
  moved.get(node)?.add(client);
  pending.set(client, merge(pending.get(client) ?? null, new Map([[node, client]])));
};

// change() with a patch that leaves the canvas as it is, in place of the first browser's
// drag.
export const reapply = () => {
  if ((changes.get("a") ?? 0) >= 1) {
    return;
  }
  changes.set("a", 1);
  pending.set("a", merge(pending.get("a") ?? null, new Map()));
};

// send() with the etag the view shows, then LayoutFile.write() in the gateway, whose
// held() reads the file and compares the etag.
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
  if (base !== etag) {
    answer.set(client, "stale");
    return;
  }
  // The browser sent the canvas its view shows, which is the file's since the base
  // matches, with the patch applied.
  staged.set(client, { canvas: new Map([...canvas, ...patch]), on: etag });
};

// LayoutFile.write(): replace() installs the canvas under the directory's lock.
export const commit = (client: Client) => {
  const next = staged.get(client) ?? null;
  if (next === null) {
    return;
  }
  staged.set(client, null);
  if (next.on !== etag) {
    answer.set(client, "stale");
    return;
  }
  for (const [node, value] of next.canvas) {
    canvas.set(node, value);
  }
  etag += 1;
  answer.set(client, "ok");
};

// Notebook.configure(): the app config keeps its etag while its content stays the same.
export const commitByContent = (client: Client) => {
  const next = staged.get(client) ?? null;
  if (
    next === null ||
    next.on !== etag ||
    nodes.some((node) => next.canvas.get(node) !== canvas.get(node))
  ) {
    commit(client);
    return;
  }
  staged.set(client, null);
  answer.set(client, "same");
};

// LayoutFile.edit() in the agent's process: held() reads the file to move a node.
export const agentRead = () => {
  if (agent !== "idle") {
    return;
  }
  agent = "reading";
  moved.get("n1")?.add("agent");
  agentStaged = { canvas: new Map([...canvas, ["n1", "agent"]]), on: etag };
};

// LayoutFile.edit(): a change that answers null, because the file holds something the
// agent has not seen, ends the edit with nothing written, so the agent made no move.
export const agentDecline = () => {
  if (agent === "idle") {
    agent = "done";
    moved.get("n1")?.delete("agent");
  }
};

// LayoutFile.edit(): replace(), which a changed file sends back to the read.
export const agentWrite = () => {
  const next = agentStaged;
  if (next === null) {
    return;
  }
  agentStaged = null;
  if (next.on !== etag) {
    agent = "idle";
    return;
  }
  for (const [node, value] of next.canvas) {
    canvas.set(node, value);
  }
  etag += 1;
  agent = "done";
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
  if (reply === "ok" || reply === "same") {
    stale.set(client, null);
    const previous = accepted.get(client) ?? null;
    accepted.set(
      client,
      seen.get(client) !== sent.base || reply === "same"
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

const quiescent = () => agent === "done" && clients.every(settled);

// Rules

/** Once every write settled, each moved node holds the place someone who moved it gave. */
export const movesNeverVanish = () =>
  !quiescent() ||
  nodes.every((node) => {
    const value = canvas.get(node) ?? "start";
    const by = moved.get(node) ?? new Set<Mover>();
    return by.size === 0 ? value === "start" : value !== "start" && by.has(value);
  });

/** A browser shows what the file holds once its writes settled and its view caught up. */
export const settledClientShowsTheFile = () =>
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

export const stops = () => {
  if (quiescent()) {
    process.exit();
  }
};
