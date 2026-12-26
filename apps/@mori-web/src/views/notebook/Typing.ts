/**
 * What becomes of code that runs while someone types it: which text goes to the host, and
 * when, and what its answers mean for the cell.
 *
 * The text goes out as it is typed, one try at a time, and what is typed meanwhile waits,
 * of which only the newest counts. A try that takes longer than {@link patience} does not
 * hold up the next one, since a later try of a cell makes the host stop the earlier one.
 *
 * Every try names the revision it was typed over. The page's own tries move that revision
 * on, so an answer to an earlier try can be what a later one was refused for.
 *
 * Every function is pure. `Typist.ts` keeps a {@link Lane} for each cell, and
 * `Typing.tla.ts` checks them against a slow host and a peer.
 *
 * @module
 */
import type * as DraftEdits from "./DraftEdits.ts";

/** How long a try may take, in milliseconds, before the next text goes out beside it. */
export const patience = 200;
/** How long to wait before code that someone else's work stopped is tried again. */
const pause = 300;
/** How many tries can be out, on a connection that answers late. */
const most = 4;

/** A try without an answer. */
interface Try {
  /** Names the request. */
  readonly key: string;
  readonly code: string;
  /** The etag it named, which the page may have moved past since. */
  readonly base: string;
  /** When it went out, in milliseconds. */
  readonly since: number;
}

/** Why the host did not take a text. */
interface Refusal<Error> {
  readonly code: string;
  readonly error: Error;
}

/** The text someone has in a cell, and the revision it was typed over. */
export interface Text extends DraftEdits.Typed {
  /** The document version that wrote the revision, which tells a later one apart. */
  readonly version: number;
}

/** One cell's typing. */
export interface Lane<Error> {
  readonly text: Text;
  /** Tries without an answer, the newest last. */
  readonly out: ReadonlyArray<Try>;
  /** Names the try that went out last, whose answer is the one that counts. */
  readonly last: string | null;
  readonly refusal: Refusal<Error> | null;
  /** The earliest time of the next try. */
  readonly after: number;
  /** The code of a try whose answer never came, which the cell may have. */
  readonly lost: string | null;
  /**
   * Whether the newest try named a revision that is gone, and whose work that was is not
   * known yet. The answer to an earlier try tells, or what the page shows next.
   */
  readonly behind: boolean;
}

/** A cell someone begins to type in. */
export const begun = <Error>(text: Text): Lane<Error> => ({
  text,
  out: [],
  last: null,
  refusal: null,
  after: 0,
  lost: null,
  behind: false,
});

/** What to do now: send the text, look again after some milliseconds, or nothing. */
export type Step =
  | { readonly _tag: "Send" }
  | { readonly _tag: "Wait"; readonly for: number }
  | { readonly _tag: "Rest" };

const rest: Step = { _tag: "Rest" };

/** What a lane does at the time `now`. */
export function next<Error>(lane: Lane<Error>, now: number): Step {
  const { text, out, refusal, after, behind } = lane;
  const newest = out.at(-1);

  if (
    text.conflict ||
    behind ||
    out.length >= most ||
    newest?.code === text.code ||
    // The host has the text, or said what is wrong with it.
    (newest === undefined && (text.code === text.from || refusal?.code === text.code))
  ) {
    return rest;
  }
  const until = Math.max(after, newest === undefined ? 0 : newest.since + patience);

  return now >= until ? { _tag: "Send" } : { _tag: "Wait", for: until - now };
}

/** The text changed to `text`. */
export const typed = <Error>(lane: Lane<Error>, text: Text): Lane<Error> => ({
  ...lane,
  text,
});

/** The text went out under `key`. */
export const sent = <Error>(
  lane: Lane<Error>,
  key: string,
  now: number,
): Lane<Error> => ({
  ...lane,
  out: [...lane.out, { key, code: lane.text.code, base: lane.text.base, since: now }],
  last: key,
});

/** Takes the try `key` out, and tells whether it was the newest. */
const answered = <Error>(lane: Lane<Error>, key: string) => {
  const out = lane.out.filter((each) => each.key !== key);

  return {
    newest: lane.last === key,
    code: lane.out.find((each) => each.key === key)?.code,
    lane: {
      ...lane,
      out,
      behind: lane.behind && (out.length > 0 || lane.lost !== null),
    },
  };
};

/** The host took a try, whose code the cell now has as the revision `written`. */
export const accepted = <Error>(
  before: Lane<Error>,
  key: string,
  { etag: base, version }: { readonly etag: string; readonly version: number },
): Lane<Error> => {
  const { lane, code } = answered(before, key);

  // An answer can come after the one to a later try, whose revision is the newer one.
  return code === undefined || version < lane.text.version
    ? lane
    : {
        ...lane,
        refusal: null,
        // This is the revision that a later try found in place of the one it named.
        behind: false,
        text: { ...lane.text, from: code, base, version, conflict: false },
      };
};

/** The host tried the code and refused it. */
export const refused = <Error>(
  before: Lane<Error>,
  key: string,
  error: Error,
): Lane<Error> => {
  const { lane, newest, code } = answered(before, key);

  return newest && code !== undefined ? { ...lane, refusal: { code, error } } : lane;
};

/** Nobody knows what became of a try, since no answer to it came. */
export const lost = <Error>(
  before: Lane<Error>,
  key: string,
  now: number,
): Lane<Error> => ({
  ...stopped(before, key, now),
  lost: before.out.find((each) => each.key === key)?.code ?? before.lost,
});

/** The host did not finish the try. */
export const stopped = <Error>(
  before: Lane<Error>,
  key: string,
  now: number,
): Lane<Error> => {
  const { lane, newest } = answered(before, key);

  return newest ? { ...lane, after: now + pause } : lane;
};

/**
 * The cell no longer had the revision that the try named. It has `current` now, which is
 * someone else's unless an earlier try of this page wrote it.
 */
export const stale = <Error>(
  before: Lane<Error>,
  key: string,
  current: string | null,
): Lane<Error> => {
  const { lane, newest } = answered(before, key);
  const named = before.out.find((each) => each.key === key)?.base;

  // The page has moved on from what the try named, so the next one names something else.
  if (!newest || named !== lane.text.base) {
    return lane;
  }

  return lane.out.length > 0 || lane.lost !== null
    ? { ...lane, behind: true }
    : {
        ...lane,
        text: { ...lane.text, base: current ?? lane.text.base, conflict: true },
      };
};

/**
 * The page shows the cell as it is after the document's version `version`.
 *
 * An etag that moved while the code stayed is a new name or new settings, and code this
 * page sent is its own, whether or not the answer that says so came. Anything else is
 * someone else's work, which the host refuses the next try for if it has not already. A
 * text in conflict keeps up with it, so that its person can replace it.
 */
export const seen = <Error>(
  lane: Lane<Error>,
  { code, etag: base, version }: DraftEdits.Shown & { readonly version: number },
): Lane<Error> => {
  const { text, out } = lane;
  const own =
    code === text.from ||
    code === text.code ||
    code === lane.lost ||
    out.some((each) => each.code === code);

  if (code === null || version <= text.version) {
    return lane;
  }
  if (own) {
    return {
      ...lane,
      lost: null,
      behind: false,
      text: { ...text, from: code, base, version, conflict: false },
    };
  }

  // A person who was told of a conflict replaces what the cell has by then.
  if (text.conflict || (lane.behind && out.length === 0)) {
    return {
      ...lane,
      lost: null,
      behind: false,
      text: { ...text, base, version, conflict: true },
    };
  }

  return lane;
};

/** Whether the cell has the text, with nothing on its way. */
export const isDone = <Error>({ text, out }: Lane<Error>) =>
  out.length === 0 && text.code === text.from;
