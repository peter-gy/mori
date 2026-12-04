/**
 * The render endpoint a gateway serves at `POST /api/hosts/<id>/render`.
 *
 * The body names a notebook and a {@link Render.Request}, and the reply carries the
 * render's {@link Render.Metadata} and its bytes in base64. The endpoint opens the
 * notebook's stream on the host with the host's own credentials, renders the state
 * the stream shows, and reads table rows through the same connection, so a render
 * needs nothing from the caller but the request. Streams stay open between renders
 * of the same notebook for {@link idle}, so a run of renders shares one.
 *
 * @example
 * ```sh
 * curl -s "$GATEWAY/api/hosts/compose/render" \
 *   -H "Authorization: Bearer $SESSION" -H "Origin: $GATEWAY" \
 *   -d '{"notebook": "coffee.mori", "cell": "chart"}' | jq -r .data | base64 -d > chart.png
 * ```
 *
 * @module
 */
import * as Session from "@mori/clients/Session";
import type { NotebookOutput } from "@mori/protocol/Schemas";
import * as Gateway from "@mori/view/Gateway";
import * as Snapshot from "@mori/view/Snapshot";
import { Cause, Duration, Effect, Exit, Option, RcMap, Schema } from "effect";
import type { Scope } from "effect";
import * as Render from "./Render.ts";
import { RenderProblem } from "./Render.ts";

/** What the endpoint takes: a notebook by id, path or name, and the render request. */
export const Body = Schema.Struct({
  notebook: Schema.String.annotate({ description: "A notebook's id, path, or name." }),
  ...Render.Request.fields,
});
export type Body = typeof Body.Type;

/** What the endpoint answers: the render's metadata and its bytes in base64. */
export const Reply = Schema.Struct({ render: Render.Metadata, data: Schema.String });
export type Reply = typeof Reply.Type;

/** How long a notebook's stream stays open after its last render. */
export const idle = Duration.seconds(30);

/** The host a request renders on, with the credentials the gateway holds for it. */
export interface Host {
  readonly id: string;
  readonly url: string;
  readonly token: string;
}

/** Who the render's notebook stream says is attached, from the caller's request. */
export type Attachment = Session.Attachment;

/** An HTTP answer: a status and a JSON body. */
export interface Answer {
  readonly status: number;
  readonly body: unknown;
}

/** Answers one render request. */
export type Handler = (
  host: Host,
  body: string,
  attachment: Attachment,
) => Promise<Answer>;

const decodeBody = Schema.decodeUnknownEffect(Schema.fromJsonString(Body));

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

/** A key for one notebook stream: the host, the notebook, and who attaches. */
const keyOf = (host: Host, notebook: string, attachment: Attachment) =>
  JSON.stringify([
    host.url,
    host.token,
    notebook,
    attachment.kind,
    attachment.name,
    attachment.identity,
  ]);

/**
 * Builds the handler. It renders with the {@link Render.Service} in context, and
 * closes the streams it holds when the scope closes.
 */
export const make: Effect.Effect<Handler, never, Render.Service | Scope.Scope> =
  Effect.gen(function* () {
    const renderer = yield* Render.Service;
    const context = yield* Effect.context<never>();
    const requests = new Map<
      string,
      { host: Host; notebook: string; attachment: Attachment }
    >();

    const streams = yield* RcMap.make({
      lookup: (key: string) =>
        Effect.acquireRelease(
          Effect.gen(function* () {
            const request = requests.get(key);
            if (request === undefined) {
              return yield* unreachable("The render request was lost.");
            }
            const client = Session.connect({
              url: request.host.url,
              token: request.host.token,
              attachment: request.attachment,
            });
            const catalog = new Session.HostSession(client);
            const record = yield* Effect.tryPromise({
              try: async () => {
                try {
                  await catalog.waitFor((state) => state.phase === "live");
                  return resolve(catalog.state.notebooks.values(), request.notebook);
                } finally {
                  catalog.close();
                }
              },
              catch: (cause) => unreachable(String(cause)),
            });
            if (record === undefined) {
              return yield* new RenderProblem({
                title: "Unknown notebook",
                detail: `Host ${request.host.id} has no notebook ${request.notebook}.`,
                next: "List the host's notebooks and name one by its id, path, or name.",
              });
            }
            const session = new Session.NotebookSession(client.notebook(record.id));
            yield* Effect.tryPromise({
              try: () =>
                session.waitFor(
                  (state) => state.status === "connected" && state.phase === "live",
                ),
              catch: (cause) => {
                session.close();
                return unreachable(String(cause));
              },
            });
            return { client, session } satisfies Opened;
          }),
          (opened) =>
            Effect.sync(() => {
              opened.session.close();
              requests.delete(key);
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
              next: "Send a notebook and one of cell, frame and canvas.",
            }),
        ),
      );
      const { notebook, ...request } = body;
      const key = keyOf(host, notebook, attachment);
      requests.set(key, { host, notebook, attachment });
      return yield* Effect.scoped(
        Effect.gen(function* () {
          const opened = yield* RcMap.get(streams, key);
          const snapshot = Snapshot.fromState(opened.session.state);
          const gateway = Gateway.Service.of({
            origin: host.url,
            identity: attachment.identity ?? "mori-render",
            client: () => opened.client,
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
              relay: async (path, query) => {
                const response = await fetch(`${host.url}${path}`, {
                  method: "POST",
                  headers: {
                    authorization: `Bearer ${host.token}`,
                    "content-type": "application/json",
                  },
                  body: query,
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
            } satisfies Reply,
          } satisfies Answer;
        }),
      );
    });

    return (host, body, attachment) =>
      Effect.runPromiseExitWith(context)(answer(host, body, attachment)).then(
        (exit) => {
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
                  next: "Try again, or read the output with output_read.",
                }),
              )
            : problem(failure.title.startsWith("Unknown") ? 404 : 422, failure);
        },
      );
  });
