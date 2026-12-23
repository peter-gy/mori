/** Builds an Effect client at the API URL supplied by discovery or the gateway.
 * @module
 */
import { Effect } from "effect";
import { HttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { ClientApi, decodeUnknownProblem } from "./Contract.ts";
import { Schemas } from "./Schemas.ts";
import { StaleBindingProblem } from "./extensions/bindings.ts";
import { StaleRelationProblem } from "./extensions/relations.ts";
import { StaleCatalogRelationProblem } from "./extensions/sql.ts";
import { NotAcceptableProblem, StaleRevisionProblem } from "./extensions/values.ts";

const knownProblems = new Set<string>([
  ...Schemas.Problem.members.map((problem) => problem.fields.type.schema.literal),
  StaleBindingProblem.fields.type.schema.literal,
  StaleRelationProblem.fields.type.schema.literal,
  StaleCatalogRelationProblem.fields.type.schema.literal,
  NotAcceptableProblem.fields.type.schema.literal,
  StaleRevisionProblem.fields.type.schema.literal,
]);

/**
 * Derives all operations, including both event streams, from the mounted contract.
 *
 * Known problems decode through each endpoint's strict schema. Newer RFC 9457 problem
 * types from a future host decode into {@link UnknownProblem} so callers receive the
 * host's `type`, `title`, `status`, `detail`, and extension fields instead of a generic
 * HTTP status error.
 */
export const make = (baseUrl: URL | string, token?: string) =>
  Effect.gen(function* () {
    const httpClient = (yield* HttpClient.HttpClient).pipe(
      HttpClient.mapRequest((request) => {
        const headers = request.url.endsWith("/events")
          ? HttpClientRequest.setHeader(request, "accept", "text/event-stream")
          : request;
        return token === undefined
          ? headers
          : HttpClientRequest.bearerToken(headers, token);
      }),
      HttpClient.transformResponse(
        Effect.flatMap(
          Effect.fnUntraced(function* (response) {
            if (
              response.request.headers.accept !== "text/event-stream" &&
              response.status >= 400 &&
              response.status < 600 &&
              response.headers["content-type"]?.split(";", 1)[0]?.trim() ===
                "application/problem+json"
            ) {
              const problem = yield* decodeUnknownProblem(yield* response.json);
              if (!knownProblems.has(problem.type)) {
                if (problem.status !== response.status) {
                  return yield* Effect.fail(
                    new HttpClientError.HttpClientError({
                      reason: new HttpClientError.DecodeError({
                        request: response.request,
                        response,
                        description:
                          "The problem status does not match the HTTP response.",
                      }),
                    }),
                  );
                }
                return yield* Effect.fail(problem);
              }
            }
            return response;
          }),
        ),
      ),
    );
    return yield* HttpApiClient.makeWith(ClientApi, { baseUrl, httpClient });
  });
