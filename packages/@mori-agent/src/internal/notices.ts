/**
 * Tells MCP clients with a session over HTTP that the list of tools changed.
 *
 * Revisions of MCP before 2026-07-28 open an event stream with `GET` for what the server
 * says on its own. The library that serves `POST` answers it with 405, so
 * {@link serve} answers it instead. A client reads the tools after `initialize`, and may
 * open its stream later or again after a lost connection. Each stream therefore begins
 * with a notice when the tools have changed since the session began, so a change in
 * between is never missed.
 *
 * @module
 */
import { Effect, Stream, SubscriptionRef } from "effect";
import {
  HttpEffect,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

/** How often the tools changed since the server started. */
export type Changes = SubscriptionRef.SubscriptionRef<number>;

const sessionHeader = "mcp-session-id";

/** How many sessions are known, which is as many as the library keeps. */
const sessionLimit = 10_000;

const notice = `data: ${JSON.stringify({
  jsonrpc: "2.0",
  method: "notifications/tools/list_changed",
})}\n\n`;

/** The notices of a session that began after `since` changes, with comments between. */
const events = (changes: Changes, since: number) =>
  Stream.merge(
    SubscriptionRef.changes(changes).pipe(
      Stream.filter((count) => count > since),
      Stream.map(() => notice),
    ),
    // A comment opens the stream at once and keeps a proxy from closing it.
    Stream.map(Stream.tick("15 seconds"), () => ": open\n\n"),
  ).pipe(Stream.encodeText);

/** Serves the event stream of every session at `path`. */
export const serve = (path: string, changes: Changes) => {
  /** The changes there had been when each session began, the one used last at the end. */
  const sessions = new Map<string, number>();
  const use = (session: string, since: number) => {
    sessions.delete(session);
    sessions.set(session, since);
    const [oldest] = sessions.keys();
    if (sessions.size > sessionLimit && oldest !== undefined) {
      sessions.delete(oldest);
    }
  };

  return HttpRouter.middleware(
    (route) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (request.url.split("?")[0] !== path) {
          return yield* route;
        }
        const before = yield* SubscriptionRef.get(changes);
        // The route refuses other origins, and any other `GET` with 405.
        const response = yield* route;
        const session = request.headers[sessionHeader];
        const since = session === undefined ? undefined : sessions.get(session);
        if (session !== undefined && since !== undefined) {
          use(session, since);
        }
        if (request.method === "POST") {
          yield* HttpEffect.appendPreResponseHandler((_request, answer) =>
            Effect.sync(() => {
              const begun = answer.headers[sessionHeader];
              if (session === undefined && begun !== undefined) {
                use(begun, before);
              }
              return answer;
            }),
          );
          return response;
        }
        const accepts = request.headers.accept?.includes("text/event-stream") === true;
        if (request.method !== "GET" || response.status !== 405 || !accepts) {
          return response;
        }
        // An unknown session tells the client to begin a new one.
        return since === undefined
          ? HttpServerResponse.empty({ status: session === undefined ? 400 : 404 })
          : HttpServerResponse.stream(events(changes, since), {
              contentType: "text/event-stream",
              headers: { "cache-control": "no-cache" },
            });
      }),
    { global: true },
  );
};
