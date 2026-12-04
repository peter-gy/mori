/**
 * Builds the production web app once for a browser test run, and hands its directory
 * to every file as `inject("web")`. Files serve it read-only through `Web.serve`, so
 * they share one build instead of each running Vite.
 *
 * @module
 */
import * as NodeChild from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type { TestProject } from "vite-plus/test/node";

declare module "vite-plus/test" {
  interface ProvidedContext {
    /** The directory holding the production web build. */
    readonly web: string;
  }
}

const root = NodePath.resolve(import.meta.dirname, "../../..");

export default async function setup(project: TestProject) {
  const directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-web-"));
  const web = NodePath.join(directory, "web");
  await NodeUtil.promisify(NodeChild.execFile)(
    NodePath.join(root, "node_modules/.bin/vp"),
    ["build", "--outDir", web],
    {
      cwd: NodePath.join(root, "apps/@mori-web"),
      env: { ...process.env, NODE_ENV: "production" },
    },
  );
  project.provide("web", web);
  return () => NodeFs.rm(directory, { recursive: true, force: true });
}
