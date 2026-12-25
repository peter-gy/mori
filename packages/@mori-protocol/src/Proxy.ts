/**
 * What a gateway forwards between a browser and a host.
 *
 * Deriving it generates the contract's OpenAPI document, which a client never needs, so
 * it lives apart from the contract that clients load.
 *
 * @example
 * ```ts
 * import * as Proxy from "@mori/protocol/Proxy";
 *
 * const forwards = (header: string) => Proxy.allowlist.requestHeaders.includes(header);
 * ```
 *
 * @module
 */
import { OpenApi } from "effect/http-api";
import { ClientApi, replay } from "./Contract.ts";

/**
 * Wire headers and response media types derived from {@link ClientApi}.
 *
 * Forwarding follows the protocol contract through these allowlists, so an endpoint or
 * header that marimo or mori adds needs no change in a gateway.
 */
export const allowlist = (() => {
  const document = OpenApi.fromApi(ClientApi);
  const requestHeaders = new Set<string>([
    "accept",
    "content-type",
    "marimo-session-id",
  ]);
  const responseHeaders = new Set<string>([
    "content-type",
    "cache-control",
    "etag",
    "location",
    replay.header,
  ]);
  const mediaTypes = new Set<string>([
    "application/json",
    "application/problem+json",
    "text/event-stream",
  ]);

  const httpMethods = [
    "get",
    "put",
    "post",
    "delete",
    "options",
    "head",
    "patch",
    "trace",
  ] as const;

  for (const pathItem of Object.values(document.paths)) {
    for (const parameter of pathItem.parameters ?? []) {
      if (parameter.in === "header") {
        requestHeaders.add(parameter.name.toLowerCase());
      }
    }
    for (const method of httpMethods) {
      const operation = pathItem[method];
      if (operation === undefined) {
        continue;
      }
      for (const parameter of operation.parameters ?? []) {
        if (parameter.in === "header") {
          requestHeaders.add(parameter.name.toLowerCase());
        }
      }
      for (const response of Object.values(operation.responses)) {
        for (const header of Object.keys(response.headers ?? {})) {
          responseHeaders.add(header.toLowerCase());
        }
        for (const type of Object.keys(response.content ?? {})) {
          const normalized = type.split(";")[0]?.trim().toLowerCase();
          if (normalized && normalized !== "*/*") {
            mediaTypes.add(normalized);
          }
        }
      }
    }
  }

  return {
    requestHeaders: [...requestHeaders].toSorted() as ReadonlyArray<string>,
    responseHeaders: [...responseHeaders].toSorted() as ReadonlyArray<string>,
    mediaTypes: mediaTypes as ReadonlySet<string>,
  };
})();
