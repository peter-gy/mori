/**
 * Code that runs while someone types it, from the key until the host has it.
 *
 * `Typing.ts` decides what goes out and what an answer means, and the spec calls it as
 * `Typist.ts` does. Requests overtake each other, and answers do too. The host works on one
 * try of a cell at a time, and a later one stops the one before. It takes code that fits
 * over the revision the try names, and refuses a try that names another. The stream shows
 * the cell some time later. The peer is anyone else on the cell.
 *
 * @covers apps/@mori-web/src/views/notebook/Typing.ts ba676a82bedc24c3
 * @bounds one cell, two texts typed one after the other (three with `--full`) of which one does not fit, and one mishap: a change by a peer, an answer that never comes, or a try that others stopped
 * @omits The cell's name and settings, whose change moves the etag as a peer does. The time that passes: a try has waited too long at any moment or it has not.
 * @mutation sendsOnce lastTextSettles the look at the newest text after an answer
 * @mutation waitsForAnswer slowTriesMakeWay the patience in `next`, so code that never ends keeps the next text waiting
 * @mutation blamesPeer onlyPeersConflict `behind`, so a try is a conflict though an earlier one of the page moved the revision on
 * @mutation trustsOldPage lastTextSettles the version in `seen`, so a page that is behind takes the text back for the cell's
 * @mutation forgetsLost onlyPeersConflict `lost`, so code of the page whose answer never came is taken for a peer's
 * @mutation goesOnInConflict peersAreNotOverwritten the rest in `next` while there is a conflict
 * @module
 */
import * as Typing from "../src/views/notebook/Typing.ts";

const variant = "none" as
  | "none"
  | "sendsOnce"
  | "waitsForAnswer"
  | "blamesPeer"
  | "trustsOldPage"
  | "forgetsLost"
  | "goesOnInConflict";

const tier = "quick" as "quick" | "full";

type Code = "start" | "one" | "half" | "two" | "theirs";
type Key = "k1" | "k2" | "k3" | "k4";

interface Request {
  readonly key: Key;
  readonly code: string;
  readonly base: string;
}

type Reply =
  | { readonly key: Key; readonly kind: "accepted"; readonly version: number }
  | { readonly key: Key; readonly kind: "refused" }
  | { readonly key: Key; readonly kind: "stopped" }
  | { readonly key: Key; readonly kind: "lost" }
  | { readonly key: Key; readonly kind: "stale"; readonly current: string };

// The host's cell, whose etag names its code. Only `half` does not fit.
let code: string = "start";
let version = 0;
/** The code of each version. */
let history: ReadonlyArray<string> = ["start"];
let running: Request | null = null;
// What is on its way, in no order.
let wire: ReadonlyArray<Request> = [];
let replies: ReadonlyArray<Reply> = [];
// The page: what someone types, the cell as the page shows it, and the lane.
let shown = { code: "start", version: 0 };
let typed = 0;
let lane: Typing.Lane<string> = Typing.begun({
  code: "start",
  from: "start",
  base: "start",
  version: 0,
  conflict: false,
});
let tries = 0;
let mishap = false;
// For the rules.
let peer = false;
let overwrote = false;

const keys: ReadonlyArray<Key> = ["k1", "k2", "k3", "k4"];
const nextKey = (): Key | undefined =>
  tries < (tier === "full" ? 4 : 3) ? keys[tries] : undefined;

/** A time at which nothing is too late, and one at which everything is. */
const at = (late: boolean) => (late ? 10_000 : 0);

const step = (late: boolean) => {
  const conflict = variant === "goesOnInConflict" ? false : lane.text.conflict;
  const found = Typing.next(
    { ...lane, text: { ...lane.text, conflict } },
    variant === "waitsForAnswer" && lane.out.length > 0 ? 0 : at(late),
  );

  return found._tag;
};

const wantsMore = () =>
  nextKey() !== undefined &&
  !(variant === "sendsOnce" && tries > 0) &&
  step(true) !== "Rest";

/** Typed: the texts come in the order one, half, two, or back to the first one. */
export const type = (text: "one" | "half" | "two" | "start") => {
  const order = ["one", "half", "two", "start"].indexOf(text);

  if (typed > (tier === "full" ? 2 : 1) || order < typed || lane.text.code === text) {
    return;
  }
  typed += 1;
  lane = Typing.typed(lane, { ...lane.text, code: text });
};

/** `go` in Typist.ts, at once or when time has passed. @fair */
export const look = (late: boolean) => {
  const key = nextKey();

  if (key === undefined || !wantsMore() || step(late) !== "Send") {
    return;
  }
  tries += 1;
  wire = [...wire, { key, code: lane.text.code, base: lane.text.base }];
  lane = Typing.sent(lane, key, 0);
};

/** `tryCell` in Notebook.ts: a later try stops the one before, and then looks at the cell. @fair */
export const arrive = (key: Key) => {
  const request = wire.find((each) => each.key === key);

  if (request === undefined) {
    return;
  }
  wire = wire.filter((each) => each.key !== key);
  if (running !== null) {
    replies = [...replies, { key: running.key, kind: "stopped" }];
    running = null;
  }
  if (request.code === code) {
    replies = [...replies, { key, kind: "accepted", version }];
  } else if (request.base !== code) {
    replies = [...replies, { key, kind: "stale", current: code }];
  } else {
    running = request;
  }
};

/** The try ends by itself. @fair */
export const finish = () => {
  if (running === null) {
    return;
  }
  const { key, code: tried } = running;

  running = null;
  if (tried === "half") {
    replies = [...replies, { key, kind: "refused" }];
    return;
  }
  overwrote = overwrote || code === "theirs";
  code = tried;
  version += 1;
  history = [...history, code];
  replies = [...replies, { key, kind: "accepted", version }];
};

/** Someone else needs the runtime. */
export const interrupt = () => {
  if (running === null || mishap) {
    return;
  }
  mishap = true;
  replies = [...replies, { key: running.key, kind: "stopped" }];
  running = null;
};

/** The peer writes the cell, which a try that runs then finds changed. */
export const peerEdits = () => {
  if (mishap || typed === 0) {
    return;
  }
  mishap = true;
  peer = true;
  code = "theirs";
  version += 1;
  history = [...history, code];
  if (running !== null) {
    replies = [...replies, { key: running.key, kind: "stale", current: code }];
    running = null;
  }
};

/** The answer to a try is lost on its way. */
export const lose = (key: Key) => {
  if (mishap || !replies.some((each) => each.key === key)) {
    return;
  }
  mishap = true;
  replies = replies.map((each): Reply =>
    each.key === key ? { key, kind: "lost" } : each,
  );
};

/** `Answered` and `Failed` in Typist.ts. @fair */
export const respond = (key: Key) => {
  const reply = replies.find((each) => each.key === key);

  if (reply === undefined) {
    return;
  }
  const own = lane.out.find((each) => each.key === key)?.code ?? "";

  replies = replies.filter((each) => each.key !== key);
  if (reply.kind === "accepted") {
    lane = Typing.accepted(lane, key, { etag: own, version: reply.version });
  } else if (reply.kind === "refused") {
    lane = Typing.refused(lane, key, "does not fit");
  } else if (reply.kind === "stopped") {
    lane = Typing.stopped(lane, key, 0);
  } else if (reply.kind === "lost") {
    lane =
      variant === "forgetsLost"
        ? Typing.stopped(lane, key, 0)
        : Typing.lost(lane, key, 0);
  } else {
    const stale = Typing.stale(
      variant === "blamesPeer"
        ? { ...lane, out: lane.out.filter((each) => each.key === key) }
        : lane,
      key,
      reply.current,
    );

    lane =
      variant === "blamesPeer"
        ? { ...stale, out: lane.out.filter((each) => each.key !== key) }
        : stale;
  }
};

/**
 * `SawCells` in Typist.ts: the stream shows one revision after another, and the page also
 * looks at the cell when something else changed. @fair
 */
export const observe = (moves: boolean) => {
  const at = shown.version + (moves ? 1 : 0);
  const next = history[at];

  if (next === undefined) {
    return;
  }
  shown = { code: next, version: at };
  lane = Typing.seen(lane, {
    code: next,
    etag: next,
    version: variant === "trustsOldPage" ? 100 : at,
  });
};

const isQuiet = () =>
  wire.length === 0 &&
  replies.length === 0 &&
  running === null &&
  shown.version === version;

/** Nothing is on its way, and nothing is to be sent. */
export const rests = () => {
  if (isQuiet() && !wantsMore()) {
    process.exit();
  }
};

// Rules

const isSettled = () =>
  lane.text.code === code ||
  lane.text.code === "half" ||
  lane.text.conflict ||
  peer ||
  nextKey() === undefined;

/**
 * The cell gets the last text, unless it does not fit or someone else has the cell.
 *
 * @leadsTo isSettled
 */
export const lastTextSettles = () => lane.text.code !== code;

/** A text is a conflict only when someone else wrote the cell. */
export const onlyPeersConflict = () => !lane.text.conflict || peer;

/** Nobody's code is replaced by a text that was typed over another. */
export const peersAreNotOverwritten = () => !overwrote;

/** A text that waits for one that takes long goes out. */
export const slowTriesMakeWay = () =>
  running === null ||
  lane.text.conflict ||
  nextKey() === undefined ||
  lane.behind ||
  running.code === lane.text.code ||
  lane.out.length !== 1 ||
  step(true) === "Send";
