/**
 * What a client is told about an edit it sent again because the answer was lost.
 *
 * The client reads a cell that says 1 and sends an edit that makes it 2. The answer
 * may be lost, and then the call tries again, or the caller asks again. Meanwhile
 * another client takes the change back or writes 3, the client's stream lags behind,
 * and the host may restart, which loses its keys and starts the versions over. An etag
 * names content, so the cell has its old etag again once the change is taken back. A
 * mori host marks a repeated answer whose change no longer stands, and other hosts do
 * not. Whether an answer is out of date by what the stream showed, and what is left of
 * a stale edit, are the shipped code.
 *
 * @covers packages/@mori-clients/src/internal/shown.ts#replacedEdit a6a6d80ea2c0f76d
 * @covers packages/@mori-clients/src/internal/shown.ts#later 1c35c64087927c42
 * @covers packages/@mori-clients/src/internal/shown.ts#see af57d27b8bb4821c
 * @covers packages/@mori-clients/src/internal/already.ts d00b0f46bbf6d924
 * @covers packages/@mori-clients/src/Client.ts#already a4bd61ef678de04e
 * @covers packages/@mori-clients/src/Mutations.ts#make.mutate d31e5c51c27f0f80
 * @covers packages/@mori-clients/src/Client.ts#Client.#anew 196aaa1299735047
 * @covers packages/@mori-core/src/Document.ts#apply 76dfb9da20e686f7
 * @bounds one cell, two changes by another client, two calls, one lost answer, one restart
 * @omits The order, created and deleted cells, and the app config, which Retries.integration.test.ts sends to a real host.
 * @omits Which key a request goes out under, which `RequestKeys` covers: here the second call has the first one's.
 * @mutation ignoresTheMark savedMeansSaved A host's word that the change is gone would not be heard.
 * @mutation ignoresTheStream savedMeansSaved Without that word, an answer would stand after the client saw the change taken back.
 * @mutation remakesWithinACall undoesOnlyWhenAsked A call's own second try would undo what another client did after the first.
 * @mutation reportsStale refusedMeansDifferent An edit that a restarted host already holds would be reported as refused.
 * @finding forgets undoesOnlyWhenAsked A call tries again after its host restarted, which forgets keys, and after another client took the change back. The cell has the content and etag the client read, so the edit is made. A host that kept no record cannot tell, and to report such a try as unknown would do so for every restart during an edit.
 * @module
 */
import * as Already from "../src/internal/already.ts";
import * as Shown from "../src/internal/shown.ts";

const variant = "none" as
  | "none"
  | "ignoresTheMark"
  | "ignoresTheStream"
  | "remakesWithinACall"
  | "reportsStale"
  | "forgets";

type Code = 1 | 2 | 3;

/** Whether the host marks an answer it repeats when the change no longer stands. */
let marks!: boolean;

// The host: the cell, the document's version, and the version its first key's edit made.
let code: Code = 1;
let version = 1;
let answered: number | null = null;
let restarted = false;
let others = 0;

// What the client's stream has shown: the content, and what the shipped code keeps.
const documentAt = (at: number) => ({
  version: at,
  order_etag: "o",
  app_config_etag: "c",
  saved_etag: null,
});
const shownAt = (at: number): Shown.Shown => ({
  complete: true,
  document: documentAt(at),
  cells: new Map([["a", at]]),
  runs: new Set(),
  runtime: null,
});
let shown: Shown.Shown = shownAt(1);

// The call under way: what was shown when it began, the etag it names, whether it
// carries the first key, and whether an earlier try may have landed.
let call: {
  readonly before: Shown.Shown;
  readonly base: string;
  readonly first: boolean;
  readonly repeats: boolean;
  /** Whether the caller had been shown that its change was taken back. */
  readonly knew: boolean;
  /** Whether another client wrote the cell since the caller asked. */
  readonly overtaken: boolean;
} | null = null;
let asked = 0;
let lost = 0;
let result: "none" | "saved" | "refused" | "unknown" = "none";

// Ghosts: whether the change was made and then replaced, whether the client was shown
// so, after which an edit that names what the cell says is a new one, and what went
// wrong at a step.
let replaced = false;
let told = false;
let savedWrongly = false;
let refusedWrongly = false;
let undid = false;

const etag = (of: Code) => "e" + String(of);

/** Another client reads the cell and writes it. */
export const write = (next: 1 | 3) => {
  if (others === 2 || code === next) {
    return;
  }
  const forgotten = restarted && answered === null && (replaced || code === 2);
  if (variant !== "forgets" && next === 1 && forgotten) {
    return;
  }
  others += 1;
  if (code === 2) {
    replaced = true;
    told = false;
  }
  code = next;
  version += 1;
  call = call === null ? null : { ...call, overtaken: true };
};

/**
 * The host's process is replaced, with the document as it is. That the change is not
 * taken back unseen around a restart is an assumption, which `forgets` drops.
 */
export const restart = () => {
  const known = call === null ? told : call.knew;
  if (restarted || (variant !== "forgets" && replaced && !known)) {
    return;
  }
  restarted = true;
  answered = null;
  version = 1;
};

/** The stream catches up. */
export const show = () => {
  if (shown.document?.version === version && told === replaced) {
    return;
  }
  shown = shownAt(version);
  told = replaced;
};

/** The client sends the edit, or sends it again when the last answer was lost. */
export const ask = () => {
  if (call !== null || asked === 2 || (asked === 1 && result !== "unknown")) {
    return;
  }
  call = {
    before: shown,
    base: etag(1),
    first: true,
    repeats: asked === 1,
    knew: told,
    overtaken: false,
  };
  asked += 1;
  result = "none";
};

const end = (next: "saved" | "refused" | "unknown") => {
  call = null;
  result = next;
};

const change = (base: string) => ({
  kind: "replace_cell" as const,
  base_etag: base,
  cell: { id: "a", code: String(code), name: "_" },
});

/**
 * The host handles a request of the call, and the client goes on with the answer. When
 * that is lost, the call tries again or gives up.
 */
export const answer = (fate: "arrives" | "tried again" | "given up") => {
  if (call === null || (fate !== "arrives" && lost === 1)) {
    return;
  }
  const { before, base, first, repeats, knew } = call;
  let reply = first ? answered : null;
  const superseded = marks && reply !== null && code !== 2;
  if (reply === null && base === etag(code)) {
    if (code !== 2) {
      undid = undid || (replaced && !knew && !(marks && repeats));
      code = 2;
      version += 1;
      replaced = false;
      told = false;
    }
    reply = version;
    answered = first ? version : answered;
  }
  if (fate !== "arrives") {
    lost = 1;
    if (fate === "given up") {
      end("unknown");
    }
    return;
  }
  if (reply !== null) {
    const outdated = Shown.replacedEdit(false)(before, {
      document: documentAt(reply),
      cells: { a: { version: reply } },
    });
    const gone =
      (superseded && variant !== "ignoresTheMark") ||
      (outdated && variant !== "ignoresTheStream");
    if (first && gone && (repeats || variant === "remakesWithinACall")) {
      call = { ...call, first: false };
      return;
    }
    savedWrongly = savedWrongly || (code !== 2 && !call.overtaken && (marks || knew));
    end("saved");
    return;
  }
  const rest = Already.rest([{ ...change(base), cell: { id: "a", code: "2" } }], {
    index: 0,
    cell: {
      id: "a",
      code: String(code),
      name: "_",
      config: { column: null, disabled: false, hide_code: false, expand_output: false },
      etag: etag(code),
    },
    document: { order: ["a"], order_etag: "o", app_config: {}, app_config_etag: "c" },
  });
  const [next] = rest === null ? [] : rest.request;
  if (next?.kind === "replace_cell" && variant !== "reportsStale") {
    call = { ...call, base: next.base_etag, first: false };
    return;
  }
  refusedWrongly = refusedWrongly || code === 2;
  end("refused");
};

// Rules

/**
 * An edit reported as saved is there, or another client wrote the cell since the caller
 * asked. With a host that marks nothing, it may also be a change whose loss the client's
 * stream had not shown when the caller asked, and will.
 */
export const savedMeansSaved = () => !savedWrongly;

/** An edit reported as refused is not there: the cell says something else. */
export const refusedMeansDifferent = () => !refusedWrongly;

/**
 * An edit undoes another client's change to it only when the caller asked again, and,
 * with a host that marks nothing, had been shown that change.
 */
export const undoesOnlyWhenAsked = () => !undid;

export const stops = () => {
  if (call === null) {
    process.exit();
  }
};
