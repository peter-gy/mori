/** Finds the built web app without loading what serves it. @module */
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import { UsageError } from "./Usage.ts";

/** Where `@mori/web` builds to, next to this app in the workspace. */
export const webDist = NodePath.resolve(import.meta.dirname, "../../@mori-web/dist");

/**
 * The built web app at `web`, defaulting to {@link webDist}, or undefined when it has
 * not been built.
 */
export const built = (web: string = webDist) =>
  NodeFs.existsSync(NodePath.join(web, "index.html")) ? web : undefined;

/** The built web app the flags name, or a usage error telling how to build it. */
export function required(webDir: string | undefined) {
  const web = built(webDir === undefined ? undefined : NodePath.resolve(webDir));

  if (web === undefined) {
    throw new UsageError(
      webDir === undefined
        ? "Build the web app first: bun run --cwd apps/@mori-web build"
        : `No index.html in ${webDir}.`,
    );
  }

  return web;
}
