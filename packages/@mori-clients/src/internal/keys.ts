/**
 * Which `Idempotency-Key` a request goes out under, and how long a key lives.
 *
 * A request whose outcome is unknown leaves its key to the next identical one, so
 * trying again never repeats work. The key is retired as soon as an identical request
 * would ask for something new, which is once the request is known to have landed, or
 * once the host accepted another that ended or replaced what it did.
 *
 * @module
 */

/** What a request acts on, for the requests that end or replace each other's work. */
export type Subject =
  | "document"
  | "runs"
  | "runtime"
  | "name"
  | "breakpoints"
  | "configuration";

/** What an identical request asks for after this one. */
export interface Intent {
  /** What the request acts on, or null for work that nothing later replaces. */
  readonly subject: Subject | null;
  /** The subjects whose earlier requests leave no key once the host accepts this one. */
  readonly ends: ReadonlyArray<Subject>;
  /** Whether it acts on whatever is there now, so that each request asks anew. */
  readonly anew: boolean;
}

/** A request the host may have accepted. */
export interface Entry<Request> {
  readonly request: Request;
  readonly key: string;
  readonly intent: Intent;
  /** The notebook the request is about, or null for one of the whole host. */
  readonly notebook: string | null;
  /** When it was first sent. */
  readonly since: number;
  /** Until when an identical request may take the key. */
  readonly until: number;
}

/** The keys of one client. */
export interface Keys<Request> {
  /** The requests whose outcome is unknown, the latest last. */
  readonly kept: ReadonlyArray<Entry<Request>>;
  /** The requests being sent whose keys may outlive them. */
  readonly sending: ReadonlyArray<Entry<Request>>;
}

/** The entry a request goes out under, and the keys while it does. */
export interface Claim<Request> {
  readonly entry: Entry<Request>;
  readonly keys: Keys<Request>;
}

/** The most requests whose keys are kept. The oldest goes first. */
const retained = 64;

/**
 * Takes the key an identical request left behind, or the fresh one. A key goes to one
 * request at a time, so two identical requests at once are two pieces of work.
 */
export const claim = <Request>(
  keys: Keys<Request>,
  fresh: Entry<Request>,
  same: (a: Request, b: Request) => boolean,
): Claim<Request> => {
  const kept = keys.kept.filter((entry) => fresh.since < entry.until);
  const entry = kept.find(({ request }) => same(request, fresh.request)) ?? fresh;
  return {
    entry,
    keys: {
      kept: kept.filter(({ key }) => key !== entry.key),
      sending: entry.intent.anew ? keys.sending : [...keys.sending, entry],
    },
  };
};

/** Lets the keys of the requests `moved` accepts go, now or once they settle. */
const retire = <Request>(
  { kept, sending }: Keys<Request>,
  moved: (entry: Entry<Request>) => boolean,
): Keys<Request> => ({
  kept: kept.filter((entry) => !moved(entry)),
  sending: sending.filter((entry) => !moved(entry)),
});

/** A request ended without a definite answer, and leaves its key unless it was retired. */
export const doubt = <Request>(
  { kept, sending }: Keys<Request>,
  entry: Entry<Request>,
): Keys<Request> => ({
  kept: sending.some(({ key }) => key === entry.key)
    ? [...kept, entry].slice(-retained)
    : kept,
  sending: sending.filter(({ key }) => key !== entry.key),
});

/** A request got a definite answer, `accepted` or not. */
export const settle = <Request>(
  keys: Keys<Request>,
  entry: Entry<Request>,
  accepted: boolean,
): Keys<Request> =>
  retire(
    keys,
    (other) =>
      other.key === entry.key ||
      (accepted &&
        other.notebook === entry.notebook &&
        other.intent.subject !== null &&
        entry.intent.ends.includes(other.intent.subject)),
  );

/** A stream showed a record of the request that carried `key`, so the request landed. */
export const saw = <Request>(keys: Keys<Request>, key: string): Keys<Request> =>
  retire(keys, (entry) => entry.key === key);
