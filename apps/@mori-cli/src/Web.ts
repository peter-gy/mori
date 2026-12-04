/**
 * Runs `@mori/web` behind a gateway that reaches every host on this machine.
 *
 * @module
 */
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import * as Gateway from "@mori/gateway/Gateway";
import * as Endpoint from "@mori/render/Endpoint";
import * as Cache from "@mori/render/Cache";
import * as Chromium from "@mori/render/Chromium";
import * as Render from "@mori/render/Render";
import { Effect, Layer } from "effect";
import type { Duration } from "effect";

/** Where `@mori/web` builds to, next to this app in the workspace. */
const webDist = NodePath.resolve(import.meta.dirname, "../../@mori-web/dist");

/** How to run the web app. */
export interface Options {
  readonly port?: number | undefined;
  readonly launchKey?: string | undefined;
  readonly publicOrigins?: ReadonlyArray<string> | undefined;
  readonly hosts?: ReadonlyArray<Gateway.ManagedHost> | undefined;
  readonly discover?: boolean | undefined;
  readonly stateDir?: string | undefined;
  /** The built web app to serve. Defaults to {@link webDist}. */
  readonly web?: string | undefined;
  /** How long the renderer's browser stays open after its last render. Defaults to a minute. */
  readonly idle?: Duration.Input | undefined;
}

/**
 * The built web app at `web`, defaulting to {@link webDist}, or undefined when it has
 * not been built.
 */
export const built = (web: string = webDist) =>
  NodeFs.existsSync(NodePath.join(web, "index.html")) ? web : undefined;

/** Serves the web app, and renders for it, until the scope closes. */
export const serve = (options: Options) =>
  Effect.gen(function* () {
    // The renderer lives as long as the gateway, so its browser closes when idle
    // and with the gateway, not when the endpoint is built.
    const renderer = yield* Layer.build(
      Render.layer.pipe(
        Layer.provide([
          Chromium.layer({ web: options.web ?? webDist, idle: options.idle }),
          Cache.layerMemory,
        ]),
      ),
    );
    const render = yield* Endpoint.make.pipe(Effect.provide(renderer));
    return yield* Gateway.serve({
      web: options.web ?? webDist,
      port: options.port,
      launchKey: options.launchKey,
      publicOrigins: options.publicOrigins,
      hosts: options.hosts,
      discover: options.discover,
      stateDir: options.stateDir,
      clientName: "mori-web",
      render,
    });
  });

/** Shows gateway addresses, including launch credentials when requested. */
export const describe = (served: Gateway.Served, printLaunchLink: boolean) => {
  const addresses = [served.open, ...served.links].map((link) =>
    printLaunchLink ? link : new URL(link).origin,
  );

  return [
    `  web    ${addresses[0]}`,
    ...addresses.slice(1).map((address) => `         ${address}`),
    ...(printLaunchLink
      ? []
      : ["  Pass --print-launch-link to print the browser launch link."]),
  ].join("\n");
};
