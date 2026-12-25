/**
 * The requests a page sends before its script has loaded.
 *
 * `boot.ts` runs inside `index.html` and asks the gateway for what the address will need
 * while the browser still loads the app, so the answers wait for the app and not the
 * other way around. {@link fetch} hands each answer to the first request that asks for
 * the same thing, and sends every other request as usual.
 *
 * @module
 */

/** One request on its way, or answered. */
interface Pending {
  /** The method, the path with its query, and the authorization, one per line. */
  readonly key: string;
  readonly response: Promise<Response>;
  readonly abort: (reason?: unknown) => void;
}

/** The requests nobody asked for yet, which `boot.ts` shares with the app. */
export type Requests = Array<Pending>;

declare global {
  interface Window {
    /** What `boot.ts` asked for. */
    moriEarly?: Requests | undefined;
  }
}

/** What two requests for the same thing have in common. */
export const keyOf = (method: string, path: string, authorization: string | null) =>
  [method, path, authorization ?? ""].join("\n");

/** Sends a request, or takes the answer of the same request sent before the app loaded. */
export const fetch: typeof globalThis.fetch = (input, init) => {
  const early = globalThis.window?.moriEarly ?? [];

  if (early.length === 0 || (typeof input === "object" && "url" in input)) {
    return globalThis.fetch(input, init);
  }
  const url = new URL(input, globalThis.location.href);
  const key = keyOf(
    init?.method ?? "GET",
    url.pathname + url.search,
    new Headers(init?.headers).get("authorization"),
  );
  const index = early.findIndex((pending) => pending.key === key);
  const [pending] = index === -1 ? [] : early.splice(index, 1);

  if (pending === undefined) {
    return globalThis.fetch(input, init);
  }
  const { signal } = init ?? {};
  if (signal?.aborted === true) {
    pending.abort(signal.reason);
  }
  signal?.addEventListener("abort", () => pending.abort(signal.reason), { once: true });

  return pending.response;
};
