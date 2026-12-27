/**
 * What becomes of code that runs while someone types it: which text goes to the host, when
 * and how, what its answers mean for the cell, and when the document is saved.
 *
 * The text goes out as it is typed, one try at a time, and what is typed meanwhile waits,
 * of which only the newest counts. A try that takes longer than {@link patience} does not
 * hold up the next one, since a later try of a cell makes the host stop the earlier one.
 * Code the host refused, or that someone stopped, stays here until it changes.
 *
 * Every try names the revision it was typed over. The page's own tries move that revision
 * on, so an answer to an earlier try can be what a later one was refused for. The name and
 * settings of the cell belong to the revision, so whoever writes the whole cell writes back
 * what that revision had.
 *
 * Every function is pure. `Typist.ts` keeps a {@link Lane} for each cell and does what it
 * says, and `Typing.tla.ts` checks them against a slow host, a peer and an impatient person.
 *
 * @module
 */
import type * as Trials from "@mori/protocol/Trials";
import type * as DraftEdits from "./DraftEdits.ts";

/** How long a try may take, in milliseconds, before the next text goes out beside it. */
const patience = 200;
/** How long to wait before code that someone else's work stopped is tried again. */
const pause = 300;
/** How long the document may lack what was typed, in milliseconds, while typing goes on. */
const lag = 3000;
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

/** Why the host has not taken a text. */
interface Refusal<Error> {
  readonly code: string;
  readonly error: Error;
  /**
   * The document version the page showed then, since a later one can have what the code
   * lacked. Null when someone stopped the code, which only they undo.
   */
  readonly version: number | null;
}

/** A revision of the cell, with the name and settings it has there. */
export interface Revision<Settings> {
  readonly code: string;
  readonly etag: string;
  /** The document version that wrote it, which tells a later one apart. */
  readonly version: number;
  readonly settings: Settings;
  /** The document the page shows it in, or null while only this page knows of it. */
  readonly document: string | null;
}

/** The text someone has in a cell, and the revision it was typed over. */
export interface Text<Settings> extends DraftEdits.Typed {
  readonly version: number;
  /** The cell's name and settings in that revision. */
  readonly settings: Settings;
}

/** One cell's typing. */
export interface Lane<Error, Settings> {
  readonly text: Text<Settings>;
  /** Tries without an answer, the newest last. */
  readonly out: ReadonlyArray<Try>;
  /** Names the try that went out last, whose answer is the one that counts. */
  readonly last: string | null;
  readonly refusal: Refusal<Error> | null;
  /** The newest document version the page showed. */
  readonly document: number;
  /** The earliest time of the next try. */
  readonly after: number;
  /** The code of each try whose answer never came, which the cell may have. */
  readonly lost: ReadonlyArray<string>;
  /**
   * Whether the newest try named a revision that is gone, and nobody knows yet whose work
   * the new one is. An earlier try that was accepted tells, or what the page shows next.
   */
  readonly behind: boolean;
  /** The newest revision on the page that someone else wrote. */
  readonly theirs: Revision<Settings> | null;
  /** Whether someone asked to run the text, whether or not it fits. */
  readonly forced: boolean;
  /** The text that was written into the cell as it is, whose way `Sent.ts` follows. */
  readonly handed: string | null;
  /** The document that has what was typed and no file has yet, and since when. */
  readonly unsaved: { readonly document: string; readonly since: number } | null;
  /** The document whose save was asked for last. */
  readonly saving: string | null;
}

/** A cell someone begins to type in. */
export const begun = <Error, Settings>(
  text: Text<Settings>,
): Lane<Error, Settings> => ({
  text,
  out: [],
  last: null,
  refusal: null,
  document: text.version,
  after: 0,
  lost: [],
  behind: false,
  theirs: null,
  forced: false,
  handed: null,
  unsaved: null,
  saving: null,
});

/**
 * What to do now: try the text, write it into the cell and run it as it is, look again after
 * some milliseconds, or nothing.
 */
export type Step =
  | { readonly _tag: "Try" }
  | { readonly _tag: "Write" }
  | { readonly _tag: "Wait"; readonly for: number }
  | { readonly _tag: "Rest" };

const rest: Step = { _tag: "Rest" };

/** Whether the cell has the text, with nothing on its way. */
export const isDone = <Error, Settings>({ text, out }: Lane<Error, Settings>) =>
  out.length === 0 && text.code === text.from;

/** Whether someone else goes on with a cell that this page is done with. */
export const isOver = <Error, Settings>(lane: Lane<Error, Settings>) =>
  isDone(lane) && lane.theirs !== null && lane.unsaved === null;

/** What a lane does at the time `now`. */
export function next<Error, Settings>(lane: Lane<Error, Settings>, now: number): Step {
  const { text, out, refusal, after, behind, forced, handed } = lane;
  const newest = out.at(-1);

  // Only a person who was told may replace what someone else wrote.
  if (text.conflict || behind || text.code === handed) {
    return rest;
  }
  if (forced && !isDone(lane) && (newest?.code ?? text.code) === text.code) {
    // A try that fits runs the text by itself, and one that is slow to answer makes way.
    return newest === undefined || now >= newest.since + patience
      ? { _tag: "Write" }
      : { _tag: "Wait", for: newest.since + patience - now };
  }
  if (
    out.length >= most ||
    newest?.code === text.code ||
    // The host said what is wrong with the text, or has it.
    refusal?.code === text.code ||
    (newest === undefined && text.code === text.from)
  ) {
    return rest;
  }
  const until = Math.max(after, newest === undefined ? 0 : newest.since + patience);

  return now >= until ? { _tag: "Try" } : { _tag: "Wait", for: until - now };
}

/** The text changed to `code`. */
export const typed = <Error, Settings>(
  lane: Lane<Error, Settings>,
  code: string,
): Lane<Error, Settings> => ({
  ...lane,
  text: { ...lane.text, code },
  // Someone who comes back to a text wants to know about it anew.
  refusal: code === lane.text.code ? lane.refusal : null,
  handed: code === lane.text.code ? lane.handed : null,
  forced: false,
});

/** Someone asked to run the text as it is. */
export const forced = <Error, Settings>(
  lane: Lane<Error, Settings>,
): Lane<Error, Settings> => ({ ...lane, forced: true });

/** The text goes into the cell as it is. Answers to its tries still count. */
export const handed = <Error, Settings>(
  lane: Lane<Error, Settings>,
): Lane<Error, Settings> => ({ ...lane, forced: false, handed: lane.text.code });

/**
 * Whether leaving the cell writes the text into it. Only another cell minds it, which is
 * where the person may be going to mend that one.
 */
export const writesOnLeaving = <Error extends { readonly cell: string }, Settings>(
  { text, refusal, behind, handed }: Lane<Error, Settings>,
  cell: string,
) =>
  !text.conflict &&
  !behind &&
  text.code !== handed &&
  refusal?.code === text.code &&
  refusal.error.cell !== cell;

/** The text went out under `key`. */
export const sent = <Error, Settings>(
  lane: Lane<Error, Settings>,
  key: string,
  now: number,
): Lane<Error, Settings> => ({
  ...lane,
  out: [...lane.out, { key, code: lane.text.code, base: lane.text.base, since: now }],
  last: key,
});

/** Takes the try `key` out, and tells whether it was the newest. */
const answered = <Error, Settings>(lane: Lane<Error, Settings>, key: string) => {
  const out = lane.out.filter((each) => each.key !== key);

  return {
    newest: lane.last === key,
    own: lane.out.find((each) => each.key === key),
    lane: { ...lane, out },
  };
};

/**
 * The host took a try, whose code the cell now has as the revision `written`. `changed`
 * tells whether this try put it there. The page can know better, as after an earlier try
 * whose answer was lost.
 */
export const accepted = <Error, Settings>(
  before: Lane<Error, Settings>,
  key: string,
  written: { readonly etag: string; readonly version: number },
  { document, changed }: { readonly document: string; readonly changed: boolean },
  now: number,
): Lane<Error, Settings> => {
  const { lane, own } = answered(before, key);
  const { etag: base, version } = written;
  const unsaved =
    changed || (own !== undefined && own.code !== lane.text.from)
      ? { document, since: lane.unsaved?.since ?? now }
      : lane.unsaved;

  // An answer can come after the one to a later try, whose revision is the newer one, and
  // after the page showed what came of the try.
  return own === undefined || version < lane.text.version
    ? { ...lane, unsaved: lane.unsaved ?? unsaved }
    : {
        ...lane,
        // This is the revision that a later try found in place of the one it named.
        behind: false,
        unsaved,
        text: { ...lane.text, from: own.code, base, version, conflict: false },
      };
};

/** The host tried the code and refused it, or nobody wants it to run, which `lasts`. */
export const refused = <Error, Settings>(
  before: Lane<Error, Settings>,
  key: string,
  error: Error,
  lasts = false,
): Lane<Error, Settings> => {
  const { lane, newest, own } = answered(before, key);

  return newest && own !== undefined
    ? {
        ...lane,
        refusal: { code: own.code, error, version: lasts ? null : lane.document },
      }
    : lane;
};

/** Nobody knows what became of a try, since no answer to it came. */
export const lost = <Error, Settings>(
  before: Lane<Error, Settings>,
  key: string,
  now: number,
): Lane<Error, Settings> => ({
  ...delayed(before, key, now),
  lost: [
    ...before.lost,
    ...before.out.flatMap((each) => (each.key === key ? [each.code] : [])),
  ],
});

/** The try came to nothing, and the host takes the code again soon. */
export const delayed = <Error, Settings>(
  before: Lane<Error, Settings>,
  key: string,
  now: number,
): Lane<Error, Settings> => {
  const { lane, newest } = answered(before, key);

  return newest ? { ...lane, after: now + pause } : lane;
};

/**
 * The host stopped the try before its end. Code that made room for other work goes out
 * again soon. Whoever interrupted the runtime wants nothing to run, so the code then rests
 * with `error` until someone changes it or asks for it.
 */
export const stopped = <Error, Settings>(
  before: Lane<Error, Settings>,
  key: string,
  by: Trials.StoppedBy,
  error: Error,
  now: number,
): Lane<Error, Settings> =>
  by === "interrupt" ? refused(before, key, error, true) : delayed(before, key, now);

/** The text is in conflict with what someone else wrote. */
const conflicting = <Error, Settings>(
  lane: Lane<Error, Settings>,
): Lane<Error, Settings> => ({
  ...lane,
  behind: false,
  lost: [],
  forced: false,
  text: {
    ...lane.text,
    ...(lane.theirs !== null && {
      base: lane.theirs.etag,
      version: lane.theirs.version,
      settings: lane.theirs.settings,
    }),
    conflict: true,
  },
});

/**
 * The cell no longer had the revision that the try named. An earlier try of this page can
 * have written the new one, or someone gave the cell another name. Only code that the page
 * shows as someone else's is a conflict.
 */
export const stale = <Error, Settings>(
  before: Lane<Error, Settings>,
  key: string,
): Lane<Error, Settings> => {
  const { lane, newest, own } = answered(before, key);

  // The page has moved on from what the try named, so the next one names something else.
  if (!newest || own?.base !== lane.text.base) {
    return lane;
  }

  return lane.theirs === null ? { ...lane, behind: true } : conflicting(lane);
};

/** The page shows the document's version `document`, which can have what a text lacked. */
export const moved = <Error, Settings>(
  lane: Lane<Error, Settings>,
  document: number,
): Lane<Error, Settings> => {
  const { refusal } = lane;

  return document <= lane.document
    ? lane
    : {
        ...lane,
        document,
        refusal: refusal !== null && refusal.version !== null ? null : refusal,
      };
};

/**
 * The page shows the cell as `shown`.
 *
 * An etag that moved while the code stayed is a new name or new settings, and code this
 * page sent is its own, whether or not the answer that says so came. Anything else is
 * someone else's work, which the host refuses the next try for if it has not already. A
 * text in conflict keeps up with it, so that its person can replace it.
 */
export const seen = <Error, Settings>(
  lane: Lane<Error, Settings>,
  shown: Revision<Settings>,
  now: number,
): Lane<Error, Settings> => {
  const { text, out } = lane;
  const { code, etag: base, version, settings, document } = shown;

  if (version <= text.version || version <= (lane.theirs?.version ?? 0)) {
    return lane;
  }
  if (
    code === text.from ||
    code === text.code ||
    code === lane.handed ||
    lane.lost.includes(code) ||
    out.some((each) => each.code === code)
  ) {
    return {
      ...lane,
      lost: lane.lost.filter((each) => each !== code),
      behind: false,
      theirs: null,
      // The answer that says so can come later or never.
      unsaved:
        code === text.from || document === null
          ? lane.unsaved
          : { document, since: lane.unsaved?.since ?? now },
      text: { ...text, from: code, base, version, settings, conflict: false },
    };
  }
  const told = { ...lane, theirs: shown };

  return text.conflict || lane.behind ? conflicting(told) : told;
};

/**
 * The document to save now, or null. Typing that rests saves, and typing that goes on
 * saves now and then.
 */
export const due = <Error, Settings>(
  { unsaved, saving }: Lane<Error, Settings>,
  now: number,
  resting: boolean,
): string | null =>
  unsaved !== null &&
  unsaved.document !== saving &&
  (resting || now - unsaved.since >= lag)
    ? unsaved.document
    : null;

/** The save of `document` was asked for. */
export const saves = <Error, Settings>(
  lane: Lane<Error, Settings>,
  document: string,
): Lane<Error, Settings> => ({ ...lane, saving: document });

/** The page has had its time to show that `document` is saved. */
export const saved = <Error, Settings>(
  lane: Lane<Error, Settings>,
  document: string,
  now: number,
): Lane<Error, Settings> => ({
  ...lane,
  unsaved:
    lane.unsaved?.document === document
      ? null
      : lane.unsaved && { ...lane.unsaved, since: now },
});
