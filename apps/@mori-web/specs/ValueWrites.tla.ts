/**
 * A person who moves a control faster than the host answers, over a live input or a
 * number in a cell's source, while a peer sets the same value.
 *
 * `ValueWrites` decides what the control sends and shows, and the spec calls it as
 * `BindingEditor` and `SourceParameter` do. The host takes a change that names the
 * revision it holds and refuses any other. The page's stream shows the host's revisions
 * later. A gesture remembers the revision on screen as it began.
 *
 * @covers apps/@mori-web/src/views/inputs/ValueWrites.ts 98e25247a40449ad
 * @bounds one control, three values settled on in turn, one change by a peer, one lost answer
 * @omits a control that waits because its page has not caught up, which takes no gesture. A runtime that restarts, which replaces the control.
 * @mutation dropsNext neverJumpsBack the change kept while another is on its way
 * @mutation namesSeen ownWorkIsNoConflict the revisions the control replaced itself, so its next change names one that is gone
 * @mutation namesLatest peersAreNotOverwritten the revision the gesture began at, so it replaces a peer's value the person never saw
 * @mutation showsTheStream neverJumpsBack the person's own value on screen until the stream has it
 * @mutation keepsWaiting everyChangeSettles the end of a change whose answer was lost
 * @module
 */
import * as ValueWrites from "../src/views/inputs/ValueWrites.ts";

const variant = "none" as
  | "none"
  | "dropsNext"
  | "namesSeen"
  | "namesLatest"
  | "showsTheStream"
  | "keepsWaiting";

/** The person settles on 1, 2 and 3 in turn. The host starts at 0, and a peer sets 9. */
type Value = 0 | 1 | 2 | 3 | 9;

/** A revision of the host's value, named by its place in the host's count. */
interface Held {
  readonly value: Value;
  readonly version: number;
}

let host: Held = { value: 0, version: 0 };
let stream: Held = { value: 0, version: 0 };
let writes: ValueWrites.State = ValueWrites.initial;
let request: ValueWrites.Write | null = null;
let answer: { readonly ok: boolean; readonly held: Held } | null = null;

// The revision on screen as the gesture under way began, and the last value settled on.
let gesture: number | null = null;
let settled: Value = 0;
let peer = false;
let losses = 0;

// For the rules: whether the person was told that a change did not go through, and
// what went wrong.
let told = false;
let refusedOwn = false;
let overwrote = false;

const onScreen = () =>
  variant === "showsTheStream"
    ? (writes.next?.value ?? writes.sending?.value ?? stream.value)
    : ValueWrites.shown(writes, stream);

const send = (step: ValueWrites.Step) => {
  writes = step.state;
  if (step.write !== null) {
    request = step.write;
  }
};

// pointerdown: the control's props carry the stream's revision.
export const begin = () => {
  if (gesture === null && settled < 3) {
    gesture = stream.version;
  }
};

// pointerup, then the component's `Committed`.
export const settle = () => {
  if (gesture === null || (settled !== 0 && settled !== 1 && settled !== 2)) {
    return;
  }
  const seen = gesture;
  const value: Value = settled === 0 ? 1 : settled === 1 ? 2 : 3;
  gesture = null;
  settled = value;
  told = false;
  if (variant === "dropsNext" && writes.sending !== null) {
    return;
  }
  send(
    ValueWrites.change(
      variant === "namesSeen" ? { ...writes, taken: null } : writes,
      value,
      String(variant === "namesLatest" ? host.version : seen),
    ),
  );
};

// The host checks the revision and applies the change at once.
export const arrive = () => {
  const write = request;
  if (write === null) {
    return;
  }
  request = null;
  if (write.base !== String(host.version)) {
    answer = { ok: false, held: host };
    // Nobody else changed the value, so the control refused its own work.
    refusedOwn ||= !peer;
    return;
  }
  // The peer's value goes only to someone whose page had shown it.
  overwrote ||= host.value === 9 && stream.value !== 9 && writes.taken?.value !== 9;
  const value =
    write.value === 1 ? 1 : write.value === 2 ? 2 : write.value === 3 ? 3 : 0;
  host = { value, version: host.version + 1 };
  answer = { ok: true, held: host };
};

export const respond = () => {
  const reply = answer;
  if (reply === null) {
    return;
  }
  answer = null;
  if (reply.ok) {
    send(
      ValueWrites.succeeded(writes, {
        value: reply.held.value,
        revision: String(reply.held.version),
        version: reply.held.version,
      }),
    );
  } else {
    writes = ValueWrites.failed(writes);
    told = true;
  }
};

// Nobody learns what became of the change, and the control says so.
export const lose = () => {
  if (answer === null || losses > 0) {
    return;
  }
  losses += 1;
  answer = null;
  if (variant !== "keepsWaiting") {
    writes = ValueWrites.failed(writes);
    told = true;
  }
};

export const observe = () => {
  if (stream.version < host.version) {
    stream = host;
  }
};

export const peerSets = () => {
  if (!peer) {
    peer = true;
    host = { value: 9, version: host.version + 1 };
  }
};

const quiet = () => request === null && answer === null && stream === host;

// The person stops, and everything on its way has arrived.
export const rests = () => {
  if (quiet() && writes.sending === null && gesture === null) {
    process.exit();
  }
};

// Rules

/** A control is not refused for what it changed itself, whatever its stream shows. */
export const ownWorkIsNoConflict = () => !refusedOwn || losses > 0;

/** A peer's value is replaced only by someone who saw it. */
export const peersAreNotOverwritten = () => !overwrote;

/**
 * The value a person settled on stays on screen, unless they were told that it did not go
 * through. The screen shows the host's value once every change settled, so with nobody
 * else on the value, the last one wins.
 */
export const neverJumpsBack = () => told || peer || onScreen() === settled;

/** Once nothing is on its way, the control waits for nothing. */
export const everyChangeSettles = () =>
  request !== null || answer !== null || writes.sending === null;
