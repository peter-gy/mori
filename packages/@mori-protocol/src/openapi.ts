/** Prints the protocol document with marimo's schema naming policy.
 * @module
 */
import { referencePolicy } from "@marimo-team/host-protocol/Host";
import { OpenApi } from "effect/http-api";
import { Api, FilesApi, SqlApi } from "./Contract.ts";

process.stdout.write(
  JSON.stringify(
    OpenApi.fromApi(Api.addHttpApi(SqlApi).addHttpApi(FilesApi), { referencePolicy }),
    null,
    2,
  ) + "\n",
);
