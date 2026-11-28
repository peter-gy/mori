/** Derives the typed host and notebook operations from mori's HTTP contract.
 * @module
 */
import { HttpApiClient } from "effect/http-api";
import { Api } from "./Contract.ts";

/** Builds a client using the current HTTP transport. */
export const make = (baseUrl: URL | string) => HttpApiClient.make(Api, { baseUrl });
