/** Prints the protocol document with marimo's schema naming policy.
 * @module
 */
import { referencePolicy } from "@marimo-team/host-protocol/Host";
import { OpenApi } from "effect/http-api";
import { Api } from "./Contract.ts";

process.stdout.write(
  JSON.stringify(OpenApi.fromApi(Api, { referencePolicy }), null, 2) + "\n",
);
