/** Renders notebooks in this process, for `Local.renders`. @module */
import type * as LayoutFile from "@mori/core/LayoutFile";
import type * as Canvas from "@mori/protocol/Canvas";
import * as Cache from "@mori/render/Cache";
import * as Chromium from "@mori/render/Chromium";
import * as Endpoint from "@mori/render/Endpoint";
import * as Raster from "@mori/render/Raster";
import * as Render from "@mori/render/Render";
import { Context, Effect, Layer } from "effect";
import * as Failure from "../Failure.ts";
import type * as Hosts from "../Hosts.ts";
import * as Renders from "../Renders.ts";

/** Reads the canvas file of a notebook, for a render to draw. */
export type Drawn = (
  host: Hosts.Watched["host"],
  notebook: string,
) => Effect.Effect<Canvas.Canvas | null, LayoutFile.LayoutUnreadable>;

/**
 * Draws through the render endpoint, in this process, on the hosts the agent works with.
 * The renderer and its browser live here too, so `mori mcp` keeps them warm between calls.
 */
const service = (drawn: Drawn) =>
  Effect.map(Endpoint.make, (handler) =>
    Renders.Service.of({
      render: (host, request, attachment) =>
        Effect.gen(function* () {
          const answer = yield* Effect.tryPromise({
            try: (signal) =>
              handler(
                {
                  id: host.id,
                  url: host.url,
                  fetch: host.fetch,
                  layout: (notebook, stopped) =>
                    Effect.runPromise(drawn(host, notebook), { signal: stopped }),
                },
                JSON.stringify(request),
                { kind: "agent", ...attachment },
                signal,
              ),
            catch: Failure.unreachable,
          });
          const outcome = Renders.answered(answer.status, answer.body);
          return "reply" in outcome
            ? outcome.reply
            : yield* Effect.fail(outcome.failure);
        }),
    }),
  );

/**
 * Renders with resvg and, given the built web app at `web`, a headless Chromium, until
 * the scope closes.
 */
export const make = (web: string | undefined, drawn: Drawn) =>
  Layer.build(
    Layer.effect(Renders.Service, service(drawn)).pipe(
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
  ).pipe(Effect.map((context) => Context.get(context, Renders.Service)));
