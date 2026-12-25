/**
 * The render endpoint in @mori/render's Endpoint: requests that read a notebook from its
 * host while the host is edited, gains the notebook, or stops.
 *
 * Each exported action is one indivisible step. A request arrives, the host answers its
 * stream with a snapshot, and the snapshot arrives and is drawn. The host moves on between
 * any two of them. An edit and a new notebook count once the host confirmed them, which
 * is when `edit` and `create` run.
 *
 * @covers packages/@mori-render/src/Endpoint.ts#read e248b3b358f1c2a1
 * @covers packages/@mori-render/src/Endpoint.ts#make b134e037869c1084
 * @bounds two requests, two edits, one new notebook, one stop
 * @omits the catalog stream, which is read anew as the notebook is and only finds its id
 * @omits the drawing, whose sharing and leaving `Cache.tla.ts` models. Its key digests the state, so a shared picture shows the state each request read
 * @mutation keepsStream pictureShowsConfirmedEdits the state comes from the stream an earlier request opened, which hears of an edit some time after the host confirmed it
 * @mutation joinsRead pictureShowsConfirmedEdits a request takes the snapshot another one is waiting for
 * @mutation keepsFailure missingOnlyWhenAbsent a notebook that was not found is remembered as missing
 * @mutation waitsForever deadlock a request waits without a bound for a host that stopped
 * @module
 */
type Request = "q1" | "q2";
type Step = "idle" | "asked" | "opening" | "drawn" | "missing" | "unanswered";
type Edits = 0 | 1 | 2;

const variant = "none" as
  | "none"
  | "keepsStream"
  | "joinsRead"
  | "keepsFailure"
  | "waitsForever";

const requests: ReadonlyArray<Request> = ["q1", "q2"];

// The host: whether it runs, whether it holds the notebook, and its confirmed edits.
let running = true;
let exists = false;
let edits: Edits = 0;

// Each request's step, and the snapshot on its way or drawn.
const step = { q1: "idle" as Step, q2: "idle" as Step };
const seen = { q1: 0 as Edits, q2: 0 as Edits };

// What the host had confirmed when each request arrived.
const confirmed = { q1: 0 as Edits, q2: 0 as Edits };
const existed = { q1: false, q2: false };

// What the dropped guards keep between requests.
let followed: Edits | null = null;
let notFound = false;

export const edit = () => {
  if (!running || !exists || edits === 2) {
    return;
  }
  edits = edits === 0 ? 1 : 2;
};

export const create = () => {
  if (!running || exists) {
    return;
  }
  exists = true;
};

export const stop = () => {
  if (!running) {
    return;
  }
  running = false;
};

// answer(): the request arrives at the endpoint.
export const ask = (request: Request) => {
  if (step[request] !== "idle") {
    return;
  }
  confirmed[request] = edits;
  existed[request] = exists;
  step[request] = "asked";

  const other = request === "q1" ? "q2" : "q1";
  if (variant === "joinsRead" && step[other] === "opening") {
    seen[request] = seen[other];
    step[request] = "opening";
  }
};

// read(): the host answers the request's own stream with what it holds now.
export const open = (request: Request) => {
  if (step[request] !== "asked") {
    return;
  }
  if (variant === "keepsFailure" && notFound) {
    step[request] = "missing";
    return;
  }
  if (variant === "keepsStream" && followed !== null) {
    seen[request] = followed;
    step[request] = "opening";
    return;
  }
  if (!running) {
    return;
  }
  if (!exists) {
    notFound = variant === "keepsFailure";
    step[request] = "missing";
    return;
  }
  seen[request] = edits;
  step[request] = "opening";
  if (variant === "keepsStream") {
    followed = edits;
  }
};

// The snapshot arrived whole, so the request draws it even when the host stops now.
export const draw = (request: Request) => {
  if (step[request] !== "opening") {
    return;
  }
  step[request] = "drawn";
};

// read(): `patience` ran out, or the host stopped while its snapshot was on the way.
export const giveUp = (request: Request) => {
  if (variant === "waitsForever" || running) {
    return;
  }
  if (step[request] !== "asked" && step[request] !== "opening") {
    return;
  }
  step[request] = "unanswered";
};

// Rules

/** A picture shows every edit the host had confirmed when its request arrived. */
export const pictureShowsConfirmedEdits = () =>
  requests.every(
    (request) => step[request] !== "drawn" || seen[request] >= confirmed[request],
  );

/** A request hears that a notebook is missing only when the host had none on arrival. */
export const missingOnlyWhenAbsent = () =>
  requests.every((request) => step[request] !== "missing" || !existed[request]);

export const stops = () => {
  if (
    requests.every(
      (request) =>
        step[request] !== "idle" &&
        step[request] !== "asked" &&
        step[request] !== "opening",
    )
  ) {
    process.exit();
  }
};
