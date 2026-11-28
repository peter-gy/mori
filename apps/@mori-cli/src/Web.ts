/**
 * Runs `@mori/web` behind a gateway that reaches every host on this machine.
 *
 * @module
 */
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import * as Gateway from "@mori/gateway/Gateway";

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
}

/**
 * The built web app at `web`, defaulting to {@link webDist}, or undefined when it has
 * not been built.
 */
export const built = (web: string = webDist) =>
  NodeFs.existsSync(NodePath.join(web, "index.html")) ? web : undefined;

/** Serves the web app until the scope closes. */
export const serve = (options: Options) =>
  Gateway.serve({
    web: options.web ?? webDist,
    port: options.port,
    launchKey: options.launchKey,
    publicOrigins: options.publicOrigins,
    hosts: options.hosts,
    discover: options.discover,
    stateDir: options.stateDir,
    clientName: "mori-web",
  });

/** Lines that tell a person how to open the web app. */
export const describe = (served: Gateway.Served) =>
  [`  web    ${served.open}`, ...served.links.map((link) => `         ${link}`)].join(
    "\n",
  );
