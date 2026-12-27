/**
 * Code that runs while someone types it, from the key until the host has it and saves it.
 *
 * `Typing.ts` decides everything, and the spec calls it as `Typist.ts` does. Requests
 * overtake each other, and answers do too. The host works on one try of a cell at a time,
 * and a later one stops the one before. It takes code that fits over the revision the try
 * names, and refuses a try that names another. The stream shows the cell before the answer
 * comes or after it. Someone can ask to run the code as it is, leave the cell, or interrupt
 * the runtime, at any moment. The peer is anyone else on the cell.
 *
 * @covers apps/@mori-web/src/views/notebook/Typing.ts ccfe15adfb85b87a
 * @covers apps/@mori-web/src/views/notebook/Typist.ts#Typist db40dbe5e2d0bfb8
 * @bounds one cell, two texts typed one after the other of which one stops another cell, two tries, and one event: someone asks to run the code (also beside a peer with `--full`, over one text), a peer changes its code or settings, an answer never comes, others stop a try, or someone interrupts it
 * @omits The time that passes: a try has waited too long at any moment or it has not. What becomes of the code once `Sent.ts` has it.
 * @mutation sendsOnce lastTextSettles the look at the newest text after an answer
 * @mutation waitsForAnswer slowTriesMakeWay the patience in `next`, so code that never ends keeps the next text waiting
 * @mutation blamesPeer onlyPeersConflict `behind`, so a try is a conflict though an earlier one of the page moved the revision on
 * @mutation trustsOldPage lastTextSettles the version in `seen`, so a page that is behind takes the text back for the cell's
 * @mutation forgetsLost onlyPeersConflict `lost`, so code of the page whose answer never came is taken for a peer's
 * @mutation goesOnInConflict peersAreNotOverwritten the rest in `next` while there is a conflict, so asking to run the code replaces a peer's
 * @mutation keepsSettings settingsStay the settings in `seen`, so code goes out with the settings the cell had at the last key
 * @mutation asksAgain refusedCodeRests the refusal in `next`, so code that someone stopped goes out for as long as the page is open
 * @mutation triesInterrupted refusedCodeRests the reason in `stopped`, so code that someone interrupted goes out again as if other work had stopped it
 * @mutation judgesByText whatFitsIsSaved what the host says of the document, so an answer that comes after the stream saves nothing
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
  | "goesOnInConflict"
  | "keepsSettings"
  | "asksAgain"
  | "triesInterrupted"
  | "judgesByText";

const tier = "quick" as "quick" | "full";

type Settings = "before" | "after";
type Key = "k1" | "k2" | "k3";
interface Refused {
  readonly cell: string;
}

interface Request {
  readonly key: Key;
  readonly code: string;
  readonly base: string;
}

interface Written extends Omit<Request, "key"> {
  readonly settings: Settings;
}

type Reply =
  | {
      readonly key: Key;
      readonly kind: "accepted";
      readonly version: number;
      readonly ran: boolean;
    }
  | { readonly key: Key; readonly kind: "refused" }
  | {
      readonly key: Key;
      readonly kind: "stopped";
      readonly by: "interrupt" | "newer-try" | "other-work";
    }
  | { readonly key: Key; readonly kind: "lost" }
  | { readonly key: Key; readonly kind: "stale" };

const etagOf = (code: string, settings: Settings) => code + "/" + settings;

// The host's cell. The code `half` runs, but another cell would not.
let code: string = "start";
let settings: Settings = "before";
let version = 0;
/** Each version's cell. */
let history: ReadonlyArray<{ readonly code: string; readonly settings: Settings }> = [
  { code: "start", settings: "before" },
];
let running: Request | null = null;
/** The version the file has, and whether the page made the last one. */
let file = 0;
let mine = false;
// What is on its way, in no order.
let wire: ReadonlyArray<Request> = [];
let write: Written | null = null;
/** The version that the page wrote whole and `Sent.ts` was told of. */
let wrote = 0;
let replies: ReadonlyArray<Reply> = [];
// The page: the version it shows, how much was typed, and the lane.
let shown = 0;
let typed = 0;
let lane: Typing.Lane<Refused, Settings> = Typing.begun({
  code: "start",
  from: "start",
  base: "start/before",
  version: 0,
  conflict: false,
  settings: "before",
});
let tries = 0;
// For the rules.
let peer = false;
let overwrote = false;
let undid = false;
let repeated = false;
/** The text the host refused, until the document changes, or that someone stopped. */
let turnedDown = "";
let halted = false;

const keys: ReadonlyArray<Key> = ["k1", "k2", "k3"];
/** Whether something came between, and whether someone asked to run the code. */
let happened = false;
let asked = false;
const nextKey = (): Key | undefined => (tries < 2 ? keys[tries] : undefined);

/** A time at which nothing is too late, and one at which everything is. */
const at = (late: boolean) => (late ? 10_000 : 0);

const step = (late: boolean) => {
  const { text, out, refusal } = lane;

  return Typing.next(
    {
      ...lane,
      refusal: variant === "asksAgain" ? null : refusal,
      text: {
        ...text,
        conflict: variant === "goesOnInConflict" ? false : text.conflict,
      },
    },
    variant === "waitsForAnswer" && out.length > 0 ? 0 : at(late),
  )._tag;
};

const wantsMore = () =>
  !(variant === "sendsOnce" && tries > 0) &&
  (step(true) === "Write" || (step(true) === "Try" && nextKey() !== undefined));

const change = (by: "me" | "peer", now: string, has: Settings) => {
  code = now;
  settings = has;
  version += 1;
  history = [...history, { code: now, settings: has }];
  mine = by === "me";
};

/** Typed: the texts come in the order one, half, two, or back to the first one. */
export const type = (text: "one" | "half" | "two" | "start") => {
  const order = ["one", "half", "two", "start"].indexOf(text);

  if (
    typed > 1 ||
    // Asking to run the code beside a peer is checked with one text.
    (asked && byPeer()) ||
    order < typed ||
    lane.text.code === text || // The cell is locked while its code goes out whole.
    write !== null
  ) {
    return;
  }
  typed += 1;
  turnedDown = "";
  halted = false;
  // `Sent.known`, which has what the page wrote before the stream shows it.
  if (wrote > shown) {
    const cell = history[wrote];

    lane =
      cell === undefined
        ? lane
        : Typing.seen(
            lane,
            {
              code: cell.code,
              etag: etagOf(cell.code, cell.settings),
              version: wrote,
              settings: cell.settings,
              document: null,
            },
            0,
          );
  }
  lane = Typing.typed(lane, text);
};

const writes = () => {
  const { base, settings: known } = lane.text;

  write = { code: lane.text.code, base, settings: known };
  lane = Typing.handed(lane);
};

/** `go` in Typist.ts, at once or when time has passed. @fair */
export const look = (late: boolean) => {
  if (!wantsMore()) {
    return;
  }
  const doing = step(late);
  const key = nextKey();

  if (doing === "Write") {
    writes();
  } else if (doing === "Try" && key !== undefined) {
    repeated = repeated || turnedDown === lane.text.code;
    tries += 1;
    wire = [...wire, { key, code: lane.text.code, base: lane.text.base }];
    lane = Typing.sent(lane, key, 0);
  }
};

const byPeer = () => peer || settings === "after";

/** Someone asks to run the code while a try of it is out. */
export const force = () => {
  if (
    !asked &&
    (!happened || (tier === "full" && typed === 1 && byPeer())) &&
    lane.out.length > 0
  ) {
    asked = true;
    lane = Typing.forced(lane);
  }
};

/** Someone reads what is wrong and goes on to another cell. */
export const leave = () => {
  if (isQuiet() && Typing.writesOnLeaving(lane, "cell")) {
    writes();
  }
};

const reply = (answer: Reply) => {
  replies = [...replies, answer];
};

/** `tryCell` in Notebook.ts: a later try stops the one before, and then looks at the cell. @fair */
export const arrive = (key: Key) => {
  const request = wire.find((each) => each.key === key);

  if (request === undefined) {
    return;
  }
  wire = wire.filter((each) => each.key !== key);
  if (running !== null) {
    reply({ key: running.key, kind: "stopped", by: "newer-try" });
    running = null;
  }
  if (request.code === code) {
    reply({ key, kind: "accepted", version, ran: false });
  } else if (request.base !== etagOf(code, settings)) {
    reply({ key, kind: "stale" });
  } else {
    running = request;
  }
};

/** The try ends by itself. @fair */
export const finish = () => {
  if (running === null) {
    return;
  }
  const { key, code: tried, base } = running;

  running = null;
  if (tried === "half") {
    reply({ key, kind: "refused" });
  } else if (base !== etagOf(code, settings)) {
    // Someone changed the cell while the code ran.
    reply({ key, kind: "stale" });
  } else {
    overwrote = overwrote || code === "theirs";
    change("me", tried, settings);
    reply({ key, kind: "accepted", version, ran: true });
  }
};

/** The cell that the page writes whole reaches the host. @fair */
export const arriveWritten = () => {
  if (write === null) {
    return;
  }
  const { code: text, base, settings: has } = write;

  write = null;
  if (base === etagOf(code, settings)) {
    overwrote = overwrote || code === "theirs";
    undid = undid || has !== settings;
    // A document keeps its version while its content stays the same.
    if (text !== code || has !== settings) {
      change("me", text, has);
    }
    // `Sent.ts` saves what it wrote.
    file = version;
    wrote = version;
  }
};

/** Someone else needs the runtime. */
export const interrupt = () => {
  if (running === null || happened || asked) {
    return;
  }
  happened = true;
  reply({ key: running.key, kind: "stopped", by: "other-work" });
  running = null;
};

/** The person stops the runtime, or what runs in it. */
export const halt = () => {
  if (running === null || happened || asked) {
    return;
  }
  happened = true;
  reply({ key: running.key, kind: "stopped", by: "interrupt" });
  running = null;
};

export const peerEdits = () => {
  if (!happened && (!asked || (tier === "full" && typed === 1)) && typed > 0) {
    happened = true;
    peer = true;
    change("peer", "theirs", settings);
  }
};

/** A peer renames the cell or hides its code. */
export const peerConfigures = () => {
  if (!happened && (!asked || (tier === "full" && typed === 1)) && typed > 0) {
    happened = true;
    change("peer", code, "after");
  }
};

/** The answer to a try is lost on its way. */
export const lose = (key: Key) => {
  if (happened || asked || !replies.some((each) => each.key === key)) {
    return;
  }
  happened = true;
  replies = replies.map((each): Reply =>
    each.key === key ? { key, kind: "lost" } : each,
  );
};

const turnDown = (key: Key, own: string, stays: boolean) => {
  if (lane.last === key && own === lane.text.code) {
    turnedDown = own;
    halted = stays;
  }
};

/** `Answered` and `Failed` in Typist.ts. @fair */
export const respond = (key: Key) => {
  const answer = replies.find((each) => each.key === key);

  if (answer === undefined) {
    return;
  }
  const own = lane.out.find((each) => each.key === key)?.code ?? "";

  replies = replies.filter((each) => each.key !== key);
  if (answer.kind === "accepted") {
    lane = Typing.accepted(
      lane,
      key,
      { etag: etagOf(own, lane.text.settings), version: answer.version },
      {
        document: String(answer.version),
        changed: variant !== "judgesByText" && answer.ran,
      },
      0,
    );
  } else if (answer.kind === "refused") {
    turnDown(key, own, false);
    lane = Typing.refused(lane, key, { cell: "other" });
  } else if (answer.kind === "stopped") {
    if (answer.by === "interrupt") {
      turnDown(key, own, true);
    }
    lane = Typing.stopped(
      lane,
      key,
      variant === "triesInterrupted" ? "other-work" : answer.by,
      { cell: "cell" },
      0,
    );
  } else if (answer.kind === "lost") {
    lane =
      variant === "forgetsLost"
        ? Typing.delayed(lane, key, 0)
        : Typing.lost(lane, key, 0);
  } else {
    const stale = Typing.stale(lane, key);

    lane =
      variant === "blamesPeer" && stale.behind
        ? { ...stale, text: { ...stale.text, conflict: true } }
        : stale;
  }
};

/**
 * `SawCells` in Typist.ts: the stream shows one revision after another, and the page also
 * looks at the cell when something else changed. @fair
 */
export const observe = (moves: boolean) => {
  const next = shown + (moves ? 1 : 0);
  const cell = history[next];

  if (cell === undefined) {
    return;
  }
  if (next > shown && !halted) {
    turnedDown = "";
  }
  shown = next;
  lane = Typing.seen(
    Typing.moved(lane, next),
    {
      code: cell.code,
      etag: etagOf(cell.code, cell.settings),
      version: variant === "trustsOldPage" ? 100 : next,
      settings: variant === "keepsSettings" ? "before" : cell.settings,
      document: variant === "judgesByText" ? null : String(next),
    },
    0,
  );
};

/** Typing rests, and what the document has is saved. @fair */
export const save = () => {
  const document = Typing.due(lane, at(true), true);

  if (document === null || !isQuiet()) {
    return;
  }
  lane = Typing.saves(lane, document);
  if (document === String(version)) {
    file = version;
  }
};

const isQuiet = () =>
  wire.length === 0 &&
  replies.length === 0 &&
  running === null &&
  write === null &&
  shown === version;

/** Nothing is on its way, and nothing is to be sent or saved. */
export const rests = () => {
  if (isQuiet() && !wantsMore() && Typing.due(lane, at(true), true) === null) {
    process.exit();
  }
};

// Rules

const isSettled = () =>
  lane.text.code === code ||
  lane.text.code === lane.handed ||
  turnedDown === lane.text.code ||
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

/** A name and settings that someone gave the cell stay, whoever writes its code. */
export const settingsStay = () => !undid;

/** A text that waits for one that takes long goes out. */
export const slowTriesMakeWay = () =>
  running === null ||
  lane.text.conflict ||
  nextKey() === undefined ||
  lane.behind ||
  running.code === lane.text.code ||
  lane.text.code === lane.handed ||
  lane.out.length !== 1 ||
  step(true) !== "Wait";

/** Code that was refused rests until it or the document changes, and stopped code until it does. */
export const refusedCodeRests = () => !repeated;

const isSaved = () => file === version || !mine;

/**
 * What the page wrote reaches the file.
 *
 * @leadsTo isSaved
 */
export const whatFitsIsSaved = () => mine && file !== version;
