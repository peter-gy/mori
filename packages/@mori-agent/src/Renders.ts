/**
 * Renders notebooks for `notebook_render` through the gateway render endpoint.
 *
 * The agent serves its own API-only gateway on a loopback port, started on the first
 * render and closed with the agent. It registers each host the agent works with and
 * calls `POST /api/hosts/<id>/render`, the endpoint `mori web` serves to the web app,
 * so an agent's picture comes from the same code path as everyone else's. The
 * renderer and its browser live in this process, so `mori mcp` keeps them warm
 * between calls.
 *
 * @module
 */
import * as Cache from "@mori/render/Cache";
import * as Chromium from "@mori/render/Chromium";
import * as Endpoint from "@mori/render/Endpoint";
import * as Raster from "@mori/render/Raster";
import * as Render from "@mori/render/Render";
import * as Gateway from "@mori/gateway/Gateway";
import { Context, Effect, Layer, Option, Schema, Scope } from "effect";
import * as Failure from "./Failure.ts";
import type * as Hosts from "./Hosts.ts";

/** A render's metadata and bytes, as the endpoint answers. */
export type Reply = Endpoint.Reply;

/** What `notebook_render` returns: the render's metadata and its bytes in base64. */
export const Result = Schema.Struct({ ...Render.Metadata.fields, data: Schema.String });
export type Result = typeof Result.Type;

/** A `notebook_render` result, or undefined for any other value. */
export const decodeResult = (value: unknown): Result | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(Result)(value));

export interface Interface {
  /** Renders `request` on `host`, announcing the agent as `attachment`. */
  readonly render: (
    host: Hosts.Host,
    request: Endpoint.Body,
    attachment: { readonly name: string; readonly identity: string },
  ) => Effect.Effect<Reply, Failure.Failure>;
}

export class Service extends Context.Service<Service, Interface>()(
  "@mori/agent/Renders",
) {}

const decodeReply = Schema.decodeUnknownOption(Endpoint.Reply);
const Problem = Schema.Struct({
  problem: Schema.Struct({ title: Schema.String, detail: Schema.String }),
  next: Schema.String,
});
const decodeProblem = Schema.decodeUnknownOption(Problem);
const decodeSession = Schema.decodeUnknownSync(Schema.Struct({ token: Schema.String }));
const decodeSummary = Schema.decodeUnknownOption(Schema.Struct({ id: Schema.String }));

/** The gateway this agent serves, with its session and the hosts registered so far. */
interface Served {
  readonly origin: string;
  readonly session: string;
  readonly registered: Map<string, string>;
}

const post = (
  served: Served,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch(`${served.origin}${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${served.session}`,
          origin: served.origin,
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: (await response.json()) as unknown };
    },
    catch: Failure.unreachable,
  });

/** The gateway's id for `host`, registering it on first use. */
const registered = (gateway: Served, host: Hosts.Host) =>
  Effect.gen(function* () {
    const known = gateway.registered.get(host.url);
    if (known !== undefined) {
      return known;
    }
    const answer = yield* post(gateway, "/api/hosts", {
      url: host.url,
      token: host.token,
      name: host.id,
    });
    const summary = decodeSummary(answer.body);
    if (answer.status !== 201 || summary._tag === "None") {
      return yield* Effect.fail(
        Failure.local(
          "The renderer could not reach the host",
          JSON.stringify(answer.body),
          "Call catalog_read to check the host is still running, then retry.",
        ),
      );
    }
    gateway.registered.set(host.url, summary.value.id);
    return summary.value.id;
  });

/** Builds the service with the renderer in context. Closing the scope stops the gateway. */
export const make = Effect.gen(function* () {
  const scope = yield* Scope.Scope;
  const handler = yield* Endpoint.make;

  const start = Effect.gen(function* () {
    const gateway = yield* Gateway.serve({
      web: null,
      port: 0,
      discover: false,
      render: handler,
    }).pipe(Scope.provide(scope));
    const session = yield* Effect.tryPromise({
      try: async () => {
        const response = await fetch(`${gateway.origin}/api/session`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${gateway.launchKey}`,
            origin: gateway.origin,
          },
        });
        return decodeSession(await response.json()).token;
      },
      catch: Failure.unreachable,
    });
    return { origin: gateway.origin, session, registered: new Map() } satisfies Served;
  });
  const served = yield* Effect.cached(
    Effect.mapError(start, (error) =>
      "problem" in error
        ? error
        : Failure.local("The renderer did not start", error.message, "Try again."),
    ),
  );

  const render: Interface["render"] = (host, request, attachment) =>
    Effect.gen(function* () {
      const gateway = yield* served;
      const id = yield* registered(gateway, host);
      const answer = yield* post(gateway, `/api/hosts/${id}/render`, request, {
        "marimo-attachment-kind": "agent",
        "marimo-attachment-name": attachment.name,
        "marimo-attachment-identity": attachment.identity,
      });
      const reply = decodeReply(answer.body);
      if (answer.status === 200 && reply._tag === "Some") {
        return reply.value;
      }
      const problem = decodeProblem(answer.body);
      return yield* Effect.fail(
        problem._tag === "Some"
          ? Failure.local(
              problem.value.problem.title,
              problem.value.problem.detail,
              problem.value.next,
            )
          : Failure.local(
              "The render failed",
              JSON.stringify(answer.body),
              "Try again, or read the output with output_read.",
            ),
      );
    });

  return Service.of({ render });
});

/**
 * Where the renderer finds the built web app, whose render page draws tables,
 * Markdown, HTML and layouts in Chromium. Without one, those render as html only.
 */
export const Web = Context.Reference<string | undefined>("@mori/agent/Renders/Web", {
  defaultValue: () => undefined,
});

/** Renders with resvg and, given the web build, a headless Chromium. */
export const layer: Layer.Layer<Service> = Layer.unwrap(
  Effect.map(Web, (web) =>
    Layer.effect(Service, make).pipe(
      Layer.provide(Render.layer),
      // Every `mori agent` call shares the pictures earlier calls kept on disk.
      Layer.provide(Cache.layerDisk),
      Layer.provide(
        web === undefined
          ? Raster.layerSvg
          : Chromium.layer({
              web,
              onInstall: (directory) =>
                process.stderr.write(
                  `mori: installing Chromium's headless shell into ${directory} to render this output. This happens once.\n`,
                ),
            }),
      ),
    ),
  ),
);
