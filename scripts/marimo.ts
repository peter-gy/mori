/** Select the upstream marimo source that setup vendors. @module */
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import { marimo as config } from "../package.json";

export const root = NodeUrl.fileURLToPath(new URL("../", import.meta.url));
export const repository = config.repository;
export const revision = config.revision;
export const local = process.env.MARIMO_CHECKOUT
  ? NodePath.resolve(root, process.env.MARIMO_CHECKOUT)
  : undefined;
export const checkout = local ?? NodePath.join(root, ".cache/marimo", revision);
