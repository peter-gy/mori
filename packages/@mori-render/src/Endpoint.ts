/**
 * The render endpoint a gateway serves at `POST /api/hosts/<id>/render`.
 *
 * The body names a notebook and a {@link Api.Request}, and the reply carries the
 * render's {@link Api.Metadata} and its bytes in base64. The endpoint opens the
 * notebook's stream on the host with the host's own credentials, renders the state
 * the stream shows, and reads table rows through the same connection, so a render
 * needs nothing from the caller but the request. Streams stay open between renders
 * of the same notebook for {@link idle}, so a run of renders shares one. A request whose
 * caller leaves stops waiting, and its render stops with the last request that wants it.
 *
 * @example
 * ```sh
 * curl -s "$GATEWAY/api/hosts/compose/render" \
 *   -H "Authorization: Bearer $SESSION" -H "Origin: $GATEWAY" \
 *   -d '{"notebook": "coffee.mori", "show": {"kind": "cell", "cell": "chart"}}' | jq -r .data | base64 -d > chart.png
 * ```
 *
 * @module
 */
import * as Session from "@mori/clients/Session";
import type * as Canvas from "@mori/protocol/Canvas";
import type { NotebookOutput } from "@mori/protocol/Schemas";
import * as Gateway from "@mori/view/Gateway";
import * as Snapshot from "@mori/view/Snapshot";
import { Cause, Data, Duration, Effect, Exit, Option, RcMap, Schema } from "effect";
import type { Scope } from "effect";
import * as Api from "./Api.ts";
import * as Render from "./Render.ts";
import { RenderProblem } from "./Render.ts";

/** How long a notebook's stream stays open after its last render. */
export const idle = Duration.seconds(30);

/** The host a request renders on, with the credentials the gateway holds for it. */
export interface Host {
  readonly id: string;
  readonly url: string;
  readonly token: string;
  /**
   * Reads the canvas file of the notebook with this id, for a host that keeps no canvas
   * in its notebooks. Answers null for a notebook with no such file to read, and rejects
   * with the reason when the file is there and does not read.
   */
  readonly layout: (
    notebook: string,
    signal: AbortSignal,
  ) => Promise<Canvas.Canvas | null>;
}

/** Who the render's notebook stream says is attached, from the caller's request. */
export type Attachment = Session.Attachment;

/** An HTTP answer: a status and a JSON body. */
export interface Answer {
  readonly status: number;
  readonly body: unknown;
}

/**
 * Answers one render request. Aborting `signal` gives the request up, which stops the
 * render unless another request waits for the same picture.
 */
export type Handler = (
  host: Host,
  body: string,
  attachment: Attachment,
  signal: AbortSignal,
) => Promise<Answer>;

const decodeBody = Schema.decodeUnknownEffect(Schema.fromJsonString(Api.Body));

/** The notebook a reference names: an id, a project-relative path, or a name. */
function resolve(
  notebooks: Iterable<NotebookOutput>,
  reference: string,
): NotebookOutput | undefined {
  const all = [...notebooks];
  const exact =
    all.find((notebook) => notebook.id === reference) ??
    all.find((notebook) => notebook.path === reference) ??
    all.find((notebook) => notebook.name === reference);
  if (exact !== undefined) {
    return exact;
  }
  const ending = all.filter(
    (notebook) =>
      notebook.path !== null &&
      (notebook.path.endsWith(`/${reference}`) ||
        notebook.path.split("/").at(-1) === reference),
  );
  return ending.length === 1 ? ending[0] : undefined;
}

const problem = (status: number, failure: RenderProblem): Answer => ({
  status,
  body: {
    problem: { title: failure.title, detail: failure.detail },
    next: failure.next,
  },
});

const unreachable = (detail: string) =>
  new RenderProblem({
    title: "The notebook stream did not open",
    detail,
    next: "Check the host is still running, then render again.",
  });

interface Opened {
  readonly client: ReturnType<typeof Session.connect>;
  readonly session: Session.NotebookSession;
}

/** Structural key for one notebook stream: the host, the notebook, and who attaches. */
class StreamKey extends Data.Class<{
  readonly hostId: string;
  readonly url: string;
  readonly token: string;
  readonly notebook: string;
  readonly kind: Attachment["kind"];
  readonly name: Attachment["name"];
  readonly identity: Attachment["identity"];
}> {}

const keyOf = (host: Host, notebook: string, attachment: Attachment) =>
  new StreamKey({
    hostId: host.id,
    url: host.url,
    token: host.token,
    notebook,
    kind: attachment.kind,
    name: attachment.name,
    identity: attachment.identity,
  });

/** `snapshot` with the canvas its layout file holds, when the notebook keeps none itself. */
const placed = (
  host: Host,
  snapshot: Snapshot.Snapshot,
  notebook: string,
  show: Api.Show,
) =>
  show.kind === "cell" || snapshot.operations.includes("mori.notebook.configure")
    ? Effect.succeed(snapshot)
    : Effect.tryPromise({
        try: (signal) => host.layout(notebook, signal),
        catch: (cause) =>
          new RenderProblem({
            title: "The canvas could not be read",
            detail: cause instanceof Error ? cause.message : String(cause),
            next: "Render a cell, or repair the canvas file and render again.",
          }),
      }).pipe(
        Effect.map((canvas) => (canvas === null ? snapshot : { ...snapshot, canvas })),
      );

/**
 * Builds the handler. It renders with the {@link Render.Service} in context, and
 * closes the streams it holds when the scope closes.
 */
export const make: Effect.Effect<Handler, never, Render.Service | Scope.Scope> =
  Effect.gen(function* () {
    const renderer = yield* Render.Service;
    const context = yield* Effect.context<never>();

    const streams = yield* RcMap.make({
      lookup: (key: StreamKey) =>
        Effect.acquireRelease(
          Effect.gen(function* () {
            const attachment: Attachment =
              key.identity === undefined
                ? { kind: key.kind, name: key.name }
                : { kind: key.kind, name: key.name, identity: key.identity };
            const client = Session.connect({
              url: key.url,
              token: key.token,
              attachment,
            });
            const record = yield* Effect.acquireUseRelease(
              Effect.sync(() => new Session.HostSession(client)),
              (catalog) =>
                Effect.tryPromise({
                  try: async () => {
                    await catalog.waitFor((state) => state.phase === "live");
                    return resolve(catalog.state.notebooks.values(), key.notebook);
                  },
                  catch: (cause) => unreachable(String(cause)),
                }).pipe(Effect.onInterrupt(() => Effect.sync(() => catalog.close()))),
              (catalog) => Effect.sync(() => catalog.close()),
            );
            if (record === undefined) {
              return yield* new RenderProblem({
                title: "Unknown notebook",
                detail: `Host ${key.hostId} has no notebook ${key.notebook}.`,
                next: "List the host's notebooks and name one by its id, path, or name.",
                status: 404,
              });
            }
            const session = new Session.NotebookSession(client.notebook(record.id));
            yield* Effect.tryPromise({
              try: () =>
                session.waitFor(
                  (state) => state.status === "connected" && state.phase === "live",
                ),
              catch: (cause) => unreachable(String(cause)),
            }).pipe(
              Effect.onError(() => Effect.sync(() => session.close())),
              Effect.onInterrupt(() => Effect.sync(() => session.close())),
            );
            return { client, session } satisfies Opened;
          }),
          (opened) =>
            Effect.sync(() => {
              opened.session.close();
            }),
        ),
      idleTimeToLive: idle,
    });

    const answer = Effect.fnUntraced(function* (
      host: Host,
      text: string,
      attachment: Attachment,
    ) {
      const body = yield* decodeBody(text).pipe(
        Effect.mapError(
          (error) =>
            new RenderProblem({
              title: "The request does not match the render endpoint",
              detail: error.message,
              next: "Send a notebook and what to `show`: a cell, a frame, or the canvas.",
            }),
        ),
      );
      const { notebook, ...request } = body;
      const key = keyOf(host, notebook, attachment);
      return yield* Effect.scoped(
        Effect.gen(function* () {
          const opened = yield* RcMap.get(streams, key);
          const snapshot = yield* placed(
            host,
            Snapshot.fromState(opened.session.state),
            opened.session.state.notebook?.id ?? notebook,
            request.show,
          );
          const gateway = Gateway.Service.of({
            origin: host.url,
            identity: attachment.identity ?? "mori-render",
            client: () => opened.client,
            observed: () => opened.client,
            request: () =>
              Effect.fail(
                new Gateway.Unreachable({
                  message: "A render reaches its host directly.",
                }),
              ),
            authorize: () => {},
          });
          const rendered = yield* renderer
            .render({
              target: {
                host: host.id,
                notebook: opened.session.state.notebook?.id ?? notebook,
              },
              snapshot,
              request,
              relay: async (path, query, signal) => {
                const response = await fetch(`${host.url}${path}`, {
                  method: "POST",
                  headers: {
                    authorization: `Bearer ${host.token}`,
                    "content-type": "application/json",
                  },
                  body: query,
                  signal,
                });
                return {
                  status: response.status,
                  type: response.headers.get("content-type") ?? "application/json",
                  body: await response.text(),
                };
              },
            })
            .pipe(Effect.provideService(Gateway.Service, gateway));
          return {
            status: 200,
            body: {
              render: rendered.metadata,
              data: Buffer.from(rendered.data).toString("base64"),
            } satisfies Api.Reply,
          } satisfies Answer;
        }),
      );
    });

    return (host, body, attachment, signal) =>
      Effect.runPromiseExitWith(context)(answer(host, body, attachment), {
        signal,
      }).then((exit) => {
        if (Exit.isSuccess(exit)) {
          return exit.value;
        }
        const failure = Option.getOrUndefined(Exit.findErrorOption(exit));
        return failure === undefined
          ? problem(
              500,
              new RenderProblem({
                title: "The render failed",
                detail: Cause.pretty(exit.cause),
                next: "Try again, or read the output with notebook_read (`output`).",
              }),
            )
          : problem(failure.status ?? 422, failure);
      });
  });
