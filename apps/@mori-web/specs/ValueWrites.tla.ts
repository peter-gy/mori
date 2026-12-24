/**
 * A person who moves a control faster than the host answers, over a live input or a
 * number in a cell's source, while a peer sets the same value.
 *
 * `ValueWrites` decides what the control sends and shows, and the spec calls it as
 * `BindingEditor` and `SourceParameter` do. The host takes a change that names the value
 * it holds and refuses any other, as a cell's etag does, so a value that is put back
 * brings its name back. The host counts its revisions, and the page's stream shows them
 * later. A gesture remembers the revision on screen as it began.
 *
 * @covers apps/@mori-web/src/views/inputs/ValueWrites.ts e4a0fea579f6705b
 * @bounds one control, three values settled on in turn, one change by a peer to a new value or back to the first one, one lost answer
 * @omits a control that waits because its page has not caught up, which takes no gesture. A runtime that restarts, which replaces the control. A live input's revisions, which are named by their count and never come back.
 * @mutation dropsNext neverJumpsBack the change kept while another is on its way
 * @mutation namesSeen onlyAPeerRefusesAChange the control's own revisions, so its next change names one that it replaced itself
 * @mutation namesOwnByName onlyAPeerRefusesAChange the version in `change`, so a value that came back is taken for one the control replaced
 * @mutation forgetsSeen onlyAPeerRefusesAChange the revision a waiting change began at, so it names the control's own one after a peer took that back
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
  | "namesOwnByName"
  | "forgetsSeen"
  | "namesLatest"
  | "showsTheStream"
  | "keepsWaiting";

/** The person settles on 1, 2 and 3 in turn. The host starts at 0. */
type Value = 0 | 1 | 2 | 3 | 9;

/** A revision of the host's value. */
interface Held {
  readonly value: Value;
  readonly version: number;
}

const start: Held = { value: 0, version: 0 };

let host: Held = start;
let stream: Held = start;
let writes: ValueWrites.State = ValueWrites.initial;
let answer: { readonly ok: boolean; readonly held: Held } | null = null;

// The change on its way to the host, and the revision its gesture began at.
let request: { readonly write: ValueWrites.Write; readonly began: Held } | null = null;

// The revision on screen as the gesture under way began, the one the change that waits
// began at, and the last value settled on.
let gesture: Held | null = null;
let waits: Held = start;
let settled: Value = 0;
let peer = false;
let losses = 0;

// For the rules: what the field shows, the last revision that was not the control's own
// work as it knows it, whether the person was told that a change did not go through, and
// what went wrong.
let screen: ReturnType<typeof ValueWrites.shown> = 0;
let foreign = 0;
let told = false;
let refusedOwn = false;
let overwrote = false;

const revisionOf = ({ value, version }: Held): ValueWrites.Revision => ({
  name: String(value),
  version,
});

const draw = () => {
  screen =
    variant === "showsTheStream"
      ? (writes.next?.value ?? writes.sending?.value ?? stream.value)
      : ValueWrites.shown(writes, stream);
};

const send = (step: ValueWrites.Step, began: Held) => {
  writes = step.state;
  if (step.write !== null) {
    request = { write: step.write, began };
  }
};

// pointerdown: the control's props carry the stream's revision.
export const begin = () => {
  if (gesture === null && settled < 3) {
    gesture = stream;
  }
};

// The base a control would name if it knew its own revisions by their names.
const byName = (seen: ValueWrites.Revision): ValueWrites.Revision =>
  writes.taken !== null && seen.name === "0" ? { ...seen, version: 0 } : seen;

// pointerup, then the component's `Committed`.
export const settle = () => {
  const began = gesture;
  if (began === null || (settled !== 0 && settled !== 1 && settled !== 2)) {
    return;
  }
  const value: Value = settled === 0 ? 1 : settled === 1 ? 2 : 3;
  const seen = revisionOf(variant === "namesLatest" ? host : began);
  gesture = null;
  settled = value;
  told = false;
  if (writes.sending !== null) {
    waits = began;
  }
  if (variant !== "dropsNext" || writes.sending === null) {
    send(
      ValueWrites.change(
        variant === "namesSeen" ? { ...writes, taken: null } : writes,
        value,
        variant === "namesOwnByName" ? byName(seen) : seen,
      ),
      began,
    );
  }
  draw();
};

// The host checks the name and applies the change at once.
export const arrive = () => {
  if (request === null) {
    return;
  }
  const { write, began } = request;
  request = null;
  if (write.base.name !== String(host.value)) {
    answer = { ok: false, held: host };
    refusedOwn ||= foreign <= began.version;
    return;
  }
  // What a peer put back as the person saw it is no news to them.
  overwrote ||=
    foreign === host.version && foreign > began.version && host.value !== began.value;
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
    const revision = revisionOf(reply.held);
    const { next } = writes;
    send(
      ValueWrites.succeeded(
        variant === "forgetsSeen" && next !== null
          ? { ...writes, next: { ...next, seen: revision } }
          : writes,
        { value: reply.held.value, revision },
      ),
      waits,
    );
  } else {
    writes = ValueWrites.failed(writes);
    told = true;
  }
  draw();
};

// Nobody learns what became of the change, and the control says so. If it landed, it is
// like anyone else's from now on.
export const lose = () => {
  if (answer === null || losses > 0) {
    return;
  }
  losses += 1;
  answer = null;
  foreign = host.version;
  if (variant !== "keepsWaiting") {
    writes = ValueWrites.failed(writes);
    told = true;
  }
  draw();
};

export const observe = () => {
  if (stream.version < host.version) {
    stream = host;
    draw();
  }
};

export const peerSets = (value: 0 | 9) => {
  if (!peer && value !== host.value) {
    peer = true;
    host = { value, version: host.version + 1 };
    foreign = host.version;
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

/** A change is refused only if someone else set the value since its gesture began. */
export const onlyAPeerRefusesAChange = () => !refusedOwn;

/** A peer's value is replaced only by someone who saw it. */
export const peersAreNotOverwritten = () => !overwrote;

/**
 * The value a person settled on stays on screen, unless they were told that it did not go
 * through. The screen shows the host's value once every change settled, so with nobody
 * else on the value, the last one wins.
 */
export const neverJumpsBack = () => told || peer || screen === settled;

/** Once nothing is on its way, the control waits for nothing. */
export const everyChangeSettles = () =>
  request !== null || answer !== null || writes.sending === null;
