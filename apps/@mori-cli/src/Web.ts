/**
 * Runs `@mori/web` behind a gateway that reaches every host on this machine.
 *
 * @module
 */
import * as Gateway from "@mori/gateway/Gateway";
import * as Endpoint from "@mori/render/Endpoint";
import * as Cache from "@mori/render/Cache";
import * as Chromium from "@mori/render/Chromium";
import * as Render from "@mori/render/Render";
import { Effect, Layer, Option } from "effect";
import type { Duration } from "effect";
import * as Credentials from "./Credentials.ts";
import { runAsync, untilSignal } from "./Program.ts";
import { paint } from "./Terminal.ts";
import * as WebBuild from "./WebBuild.ts";

/** How to run the web app. */
export interface Options {
  readonly port?: number | undefined;
  readonly launchKey?: string | undefined;
  readonly publicOrigins?: ReadonlyArray<string> | undefined;
  readonly signIn?: string | undefined;
  readonly hosts?: ReadonlyArray<Gateway.ManagedHost> | undefined;
  readonly discover?: boolean | undefined;
  readonly stateDir?: string | undefined;
  /** The built web app to serve. Defaults to {@link WebBuild.webDist}. */
  readonly web?: string | undefined;
  /** How long the renderer's browser stays open after its last render. Defaults to a minute. */
  readonly idle?: Duration.Input | undefined;
}

/** Serves the web app, and renders for it, until the scope closes. */
export const serve = (options: Options) =>
  Effect.gen(function* () {
    // The renderer lives as long as the gateway, so its browser closes when idle
    // and with the gateway, not when the endpoint is built.
    const renderer = yield* Layer.build(
      Render.layer.pipe(
        Layer.provide([
          Chromium.layer({ web: options.web ?? WebBuild.webDist, idle: options.idle }),
          Cache.layerMemory,
        ]),
      ),
    );
    const render = yield* Endpoint.make.pipe(Effect.provide(renderer));
    return yield* Gateway.serve({
      web: options.web ?? WebBuild.webDist,
      port: options.port,
      launchKey: options.launchKey,
      publicOrigins: options.publicOrigins,
      signIn: options.signIn,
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

/** What the flags of a command that serves the web app say. */
export interface Flags {
  readonly port: number;
  readonly keyFile: Option.Option<string>;
  readonly printLaunchLink: boolean;
  readonly publicOrigins: ReadonlyArray<string>;
  readonly signIn: Option.Option<string>;
  readonly noDiscovery: boolean;
  readonly web: Option.Option<string>;
}

/** `mori web`, until a signal stops it. */
export const command = (config: Flags) =>
  Effect.gen(function* () {
    const web = yield* runAsync(() =>
      Promise.resolve(WebBuild.required(Option.getOrUndefined(config.web))),
    );
    const launchKey = yield* runAsync(() =>
      Credentials.read(Option.getOrUndefined(config.keyFile), "key-file"),
    );
    yield* untilSignal(
      "web",
      Effect.gen(function* () {
        const served = yield* serve({
          port: config.port,
          web,
          launchKey,
          publicOrigins:
            config.publicOrigins.length > 0 ? config.publicOrigins : undefined,
          signIn: Option.getOrUndefined(config.signIn),
          discover: !config.noDiscovery,
        });

        process.stdout.write(
          [
            `${paint("bold", "mori")} web`,
            "",
            describe(served, config.printLaunchLink),
            "",
            paint("dim", "Ctrl-C to stop"),
            "",
          ].join("\n"),
        );

        return yield* Effect.never;
      }),
    );
  });
