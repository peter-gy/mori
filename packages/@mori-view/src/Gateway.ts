/**
 * Reaches every host through a `@mori/gateway`, from the browser page it serves.
 *
 * The gateway serves the page and the API on one origin. A launch link carries a key
 * in its fragment, which {@link authenticate} trades for a session token. Every request
 * of the page, its notebook streams included, sends the token as `Authorization:
 * Bearer <token>`, and {@link layerBrowser} keeps it in `sessionStorage`, so a reload
 * keeps the tab's session while other tabs and other local services never see it.
 * {@link Hosts} lists the hosts the gateway can reach. `Clients` speaks the host
 * protocol with one of them, which takes the protocol's schemas, so a page that only
 * lists hosts does without it.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import * as Gateway from "@mori/view/Gateway";
 *
 * const program = Effect.gen(function* () {
 *   const gateway = yield* Gateway.Service;
 *   const hosts = yield* gateway.request("/api/hosts");
 * }).pipe(Effect.provide(Gateway.layerBrowser()));
 * ```
 *
 * @module
 */
import type { Attachment } from "@mori/clients/Session";
import { Query, Command } from "effect/ui";
import { Clock, Context, Effect, Layer, Schedule, Schema } from "effect";

/** A host as the gateway lists it, without its token. */
export const HostSummary = Schema.Struct({
  /** The connection id. A discovered host gets a new id when its process restarts. */
  id: Schema.String,
  name: Schema.String,
  /** The host's own API URL, for display. Requests go through the gateway. */
  url: Schema.String,
  /** `managed`, `local` for a discovered host, or `manual`. */
  source: Schema.String,
  /** The engine behind the host, such as `sql`, `js`, or `python`. */
  engine: Schema.String,
  description: Schema.NullOr(Schema.String),
  pid: Schema.NullOr(Schema.Number),
});
export type HostSummary = typeof HostSummary.Type;

/** The browser has no session with the gateway: open the printed launch link. */
export class SessionRequired extends Schema.TaggedError<SessionRequired>()(
  "@mori/view/SessionRequired",
  {
    message: Schema.String,
    /** The path on the gateway's origin that hands out a session, when there is one. */
    signIn: Schema.optional(Schema.String),
  },
) {}

/** The gateway did not answer, or answered with something unexpected. */
export class Unreachable extends Schema.TaggedError<Unreachable>()(
  "@mori/view/Unreachable",
  {
    message: Schema.String,
  },
) {}

/** The gateway refused a request, with the reason it gave. */
export class Rejected extends Schema.TaggedError<Rejected>()("@mori/view/Rejected", {
  message: Schema.String,
}) {}

/** The process that served a document has stopped, and nothing serves it in its place yet. */
export class HostAway extends Schema.TaggedError<HostAway>()("@mori/view/HostAway", {
  message: Schema.String,
}) {}

/** How a page reaches the gateway. */
export interface Interface {
  /** The gateway's origin, such as `http://127.0.0.1:2780`. */
  readonly origin: string;
  /** Groups the notebook streams of this page into one attachment. */
  readonly identity: string;
  /** Sends a request with the tab's session, wherever on the gateway it goes. */
  readonly fetch: typeof globalThis.fetch;
  /** Who this page's notebook streams say is attached. */
  readonly attachment: Attachment;
  /** Times the clients' deadlines, retries and reconnects, when not the system clock. */
  readonly clock: Clock.Clock | undefined;
  /** Sends a request to the gateway's own API, such as `/api/hosts`. */
  readonly request: (
    path: string,
    init?: RequestInit,
  ) => Effect.Effect<Response, Unreachable>;
  /** Sends `token` as the session on every later request, and keeps it for the tab. */
  readonly authorize: (token: string) => void;
}

/** The gateway this page talks to. */
export class Service extends Context.Service<Service, Interface>()(
  "@mori/view/Gateway",
) {}

/** How to reach a gateway. */
export interface Options {
  readonly origin: string;
  /** Defaults to a random identity. */
  readonly identity?: string | undefined;
  /** The attachment name notebook streams announce. Defaults to `mori-web`. */
  readonly name?: string | undefined;
  /** Sends each request. Defaults to `globalThis.fetch`. */
  readonly fetch?: typeof globalThis.fetch | undefined;
  /**
   * Keeps the session token across reloads, such as the tab's `sessionStorage`.
   * Defaults to none, so the token lives as long as the gateway value. A storage that
   * throws, as a blocked one does, counts as none.
   */
  readonly storage?: Pick<Storage, "getItem" | "setItem"> | undefined;
  /** Times the clients' deadlines, retries and reconnects. Defaults to the system clock. */
  readonly clock?: Clock.Clock | undefined;
}

const sessionKey = "mori-web-session";

/** An id nobody else has, also on a page without `crypto.randomUUID`, as over plain HTTP. */
export const randomId = () =>
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(12)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

/** A gateway at `origin`. */
export function make(options: Options): Interface {
  const base = options.fetch ?? globalThis.fetch.bind(globalThis);
  const identity = options.identity ?? randomId();
  const name = options.name ?? "mori-web";
  let session: string | null = null;

  try {
    session = options.storage?.getItem(sessionKey) ?? null;
  } catch {
    session = null;
  }

  // The token is read on each request, so a client made before the session started,
  // such as a cached query's, sends it once it exists.
  const send: typeof globalThis.fetch = (input, init) => {
    const headers = new Headers(init?.headers);

    if (session === null || headers.has("authorization")) {
      return base(input, init);
    }
    headers.set("authorization", `Bearer ${session}`);

    return base(input, { ...init, headers });
  };

  return {
    origin: options.origin,
    identity,
    fetch: send,
    attachment: { kind: "browser", name, identity },
    clock: options.clock,
    request: (path, init) =>
      Effect.tryPromise({
        try: (signal) => send(new URL(path, options.origin), { ...init, signal }),
        catch: () => new Unreachable({ message: "The gateway is not answering." }),
      }),
    authorize: (token) => {
      session = token;

      try {
        options.storage?.setItem(sessionKey, token);
      } catch {
        // A blocked storage keeps the session in memory, until the page reloads.
      }
    },
  };
}

/** A gateway at `origin`, such as one a test serves, on the clock the layer is built with. */
export const layer = (options: Options): Layer.Layer<Service> =>
  Layer.effect(
    Service,
    Effect.map(Clock.Clock, (clock) => make({ clock, ...options })),
  );

const tabIdentity = () => {
  const key = "mori-web-identity";

  try {
    const stored = globalThis.sessionStorage.getItem(key);

    if (stored !== null) {
      return stored;
    }
    const fresh = randomId();
    globalThis.sessionStorage.setItem(key, fresh);

    return fresh;
  } catch {
    return randomId();
  }
};

const tabStorage = () => {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
};

/**
 * The gateway that served this page.
 *
 * The identity and the session last as long as the tab, so a reload keeps one
 * attachment per tab and needs no launch link.
 */
export const layerBrowser = (
  options: Pick<Options, "fetch"> = {},
): Layer.Layer<Service> =>
  Layer.sync(Service, () =>
    make({
      ...options,
      origin: globalThis.location.origin,
      identity: tabIdentity(),
      storage: tabStorage(),
    }),
  );

const Problem = Schema.Struct({
  code: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  sign_in: Schema.optional(Schema.String),
});

/** The code and reason a refusal of the gateway carries. */
export const reasonOf = Effect.fnUntraced(function* (
  response: Response,
  fallback: string,
) {
  const body = yield* Effect.promise(() => response.text().catch(() => "{}"));
  const problem = yield* Schema.decodeEffect(Schema.fromJsonString(Problem))(body).pipe(
    Effect.orElseSucceed((): typeof Problem.Type => ({})),
  );

  return {
    code: problem.code,
    message: problem.error ?? fallback,
    signIn: problem.sign_in,
  };
});

/** Reads a JSON answer of the gateway, and fails when it is not what `schema` says. */
export const readJson = <S extends Schema.Top>(schema: S) =>
  Effect.fnUntraced(function* (response: Response) {
    const body = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () => new Unreachable({ message: "The gateway's answer broke off." }),
    });

    return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(body).pipe(
      Effect.mapError(
        () => new Unreachable({ message: "The gateway sent an unexpected answer." }),
      ),
    );
  });

/**
 * Gives up on an answer that takes far longer than the gateway's own work, which reads a
 * host's catalog for four seconds at most. A request that got lost would never end.
 */
const inTime = Effect.timeoutOrElse({
  duration: "10 seconds",
  orElse: () => new Unreachable({ message: "The gateway is not answering." }),
});

const SessionAccess = Schema.Struct({ canRegisterHosts: Schema.Boolean });
const SessionToken = Schema.Struct({ token: Schema.String });

/**
 * Starts a session with the gateway, trading `key` for a session token first.
 *
 * Without a key it only checks the session the tab already has. Fails with
 * {@link SessionRequired} when neither works, and with {@link Unreachable} once the
 * gateway did not answer three times in a row. A browser drops the connections it is
 * making when the network changes, so one failure says little.
 */
export const authenticate = (key: string | null) =>
  Effect.retry(startSession(key), {
    schedule: Schedule.spaced("250 millis"),
    times: 2,
    while: (error) => error._tag === "@mori/view/Unreachable",
  });

const startSession = Effect.fnUntraced(function* (key: string | null) {
  const gateway = yield* Service;

  if (key !== null) {
    const exchanged = yield* gateway
      .request("/api/session", {
        method: "POST",
        headers: { authorization: `Bearer ${key}` },
      })
      .pipe(inTime);

    if (!exchanged.ok) {
      const { message, signIn } = yield* reasonOf(
        exchanged,
        "This launch link is not valid.",
      );

      return yield* new SessionRequired({ message, signIn });
    }
    const { token } = yield* readJson(SessionToken)(exchanged);
    gateway.authorize(token);
  }

  const checked = yield* inTime(gateway.request("/api/session"));

  if (checked.status === 401) {
    const { message, signIn } = yield* reasonOf(
      checked,
      "Open the launch link the gateway printed.",
    );

    return yield* new SessionRequired({ message, signIn });
  }

  if (!checked.ok) {
    return yield* new Unreachable({
      message: `The gateway answered ${checked.status}.`,
    });
  }
  return yield* readJson(SessionAccess)(checked);
});

/** The invalidation tag of {@link Hosts}. */
export const HostsTag = Query.Tag("@mori/view/Gateway/hosts");

/** Every host the gateway can reach, rechecked every few seconds to find new ones. */
export class Hosts extends Query.Service<Hosts>()("@mori/view/Gateway/Hosts", {
  success: Schema.Array(HostSummary),
  error: Schema.Union([SessionRequired, Unreachable]),
  staleTime: "2 seconds",
  refetchInterval: "4 seconds",
  tags: [HostsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Service;
      const decode = readJson(Schema.Array(HostSummary));

      return () =>
        Effect.gen(function* () {
          const response = yield* gateway.request("/api/hosts");

          if (response.status === 401) {
            return yield* new SessionRequired({
              message: "Open the launch link the gateway printed.",
            });
          }

          return yield* decode(response);
        });
    }),
  );
}

/** This page's attachment identity, so a view can tell its own attachment apart. */
export class Identity extends Query.Service<Identity>()("@mori/view/Gateway/Identity", {
  success: Schema.String,
  staleTime: "Infinity",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Service;

      return () => Effect.succeed(gateway.identity);
    }),
  );
}

/** A current notebook target and its bookmark when it has a verified local file. */
export const NotebookLink = Schema.Struct({
  host: Schema.String,
  notebook: Schema.String,
  source: Schema.NullOr(Schema.String),
});

/**
 * Resolves a workspace address before the page opens any notebook stream, and again once
 * the notebook's host has gone, since a host that starts again has a new id and gives its
 * notebooks new ones.
 */
export class ResolveNotebook extends Command.Service<ResolveNotebook>()(
  "@mori/view/Gateway/ResolveNotebook",
  {
    args: {
      address: Schema.Union([
        Schema.Struct({ host: Schema.String, notebook: Schema.String }),
        Schema.Struct({ source: Schema.String }),
      ]),
    },
    success: NotebookLink,
    error: Schema.Union([Rejected, Unreachable, HostAway, SessionRequired]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Service;
      const decode = readJson(NotebookLink);

      // The gateway answers 503 while the notebook's host cannot list its notebooks, is
      // still indexing them, or keeps saving the notebook's file as the gateway reads
      // it, which ends soon, and a proxy in front of a gateway that is down answers 502,
      // so the address is tried a few times.
      return ({ address }) =>
        Effect.gen(function* () {
          const query = new URLSearchParams(address);
          const response = yield* inTime(
            gateway.request(`/api/notebook-links?${query}`),
          );

          if (!response.ok) {
            const { code, message } = yield* reasonOf(
              response,
              "The gateway could not open the document.",
            );
            if (code === "session-required") {
              return yield* new SessionRequired({ message });
            }
            return yield* response.status >= 500
              ? new Unreachable({ message })
              : code === "notebook-link-host-unavailable"
                ? new HostAway({ message })
                : new Rejected({ message });
          }

          return yield* decode(response);
        }).pipe(
          Effect.retry({
            schedule: Schedule.spaced("1 second"),
            times: 2,
            while: (error) => error._tag === "@mori/view/Unreachable",
          }),
        );
    }),
  );
}

/** Registers a host by its API URL and token, so the gateway lists it as `manual`. */
export class AddHost extends Command.Service<AddHost>()("@mori/view/Gateway/AddHost", {
  args: { url: Schema.String, token: Schema.String, name: Schema.String },
  success: HostSummary,
  error: Schema.Union([Rejected, Unreachable]),
  invalidates: () => [HostsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Service;
      const decode = readJson(HostSummary);

      return ({ url, token, name }) =>
        Effect.gen(function* () {
          const response = yield* gateway.request("/api/hosts", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(name === "" ? { url, token } : { url, token, name }),
          });

          if (!response.ok) {
            const { message } = yield* reasonOf(
              response,
              "The gateway refused the host.",
            );

            return yield* new Rejected({ message });
          }

          return yield* decode(response);
        });
    }),
  );
}
