/** Builds an Effect client at the API URL supplied by discovery or the gateway.
 * @module
 */
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { ClientApi } from "./Contract.ts";

/** Derives all operations, including both event streams, from the mounted contract. */
export const make = (baseUrl: URL | string, token?: string) =>
  HttpApiClient.make(ClientApi, {
    baseUrl,
    transformClient: (client) =>
      HttpClient.mapRequest(client, (request) => {
        const headers = request.url.endsWith("/events")
          ? HttpClientRequest.setHeader(request, "accept", "text/event-stream")
          : request;
        return token === undefined
          ? headers
          : HttpClientRequest.bearerToken(headers, token);
      }),
  });
