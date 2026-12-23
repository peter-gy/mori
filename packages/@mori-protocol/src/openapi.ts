/**
 * Prints the OpenAPI document of mori's hosts, or with `--mori` the part mori adds to
 * marimo's host protocol, which `openapi.json` records.
 *
 * @module
 */
import * as NodeUtil from "node:util";
import { additions, complete } from "./document.ts";

const { values } = NodeUtil.parseArgs({
  options: { mori: { type: "boolean", default: false } },
});

process.stdout.write(
  JSON.stringify(values.mori ? additions : complete, null, 2) + "\n",
);
