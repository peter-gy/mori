/** Builds an Effect client at the API URL supplied by discovery or the gateway.
 * @module
 */
import type { Schema } from "effect";
import { Effect } from "effect";
import { HttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import type { HttpApi, HttpApiGroup } from "effect/http-api";
import { HttpApiClient } from "effect/http-api";
import type { UnknownProblem } from "./Contract.ts";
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

type Send = HttpClient.HttpClient.With<
  HttpClientError.HttpClientError | Schema.SchemaError | UnknownProblem
>;

/** The client Effect derives from the whole contract at once. */
const whole = (baseUrl: URL | string, httpClient: Send) =>
  HttpApiClient.makeWith(ClientApi, { baseUrl, httpClient });

type Groups =
  typeof ClientApi extends HttpApi.HttpApi<string, infer Found> ? Found : never;
type GroupName = HttpApiGroup.Identifier<Groups>;
type Operation = HttpApiGroup.EndpointsWithIdentifier<Groups, GroupName>["identifier"];

/** A group of the contract by the names of its operations. */
interface Group {
  readonly identifier: GroupName;
  readonly endpoints: Readonly<Record<string, { readonly identifier: Operation }>>;
}

/**
 * A client whose operations are each built the first time someone calls them.
 *
 * Building one compiles the schemas of its request and of every answer. The contract has
 * some fifty operations and a caller uses a few, so building all of them would take
 * longer than what the caller came for.
 */
function onDemand(baseUrl: URL | string, httpClient: Send) {
  const groups = Object.values<Group>(ClientApi.groups).map((group) => {
    const operations = {};
    for (const { identifier } of Object.values(group.endpoints)) {
      Object.defineProperty(operations, identifier, {
        configurable: true,
        enumerable: true,
        get: () => {
          const value = Effect.runSync(
            HttpApiClient.endpoint(ClientApi, {
              group: group.identifier,
              endpoint: identifier,
              baseUrl,
              httpClient,
            }),
          );
          Object.defineProperty(operations, identifier, { enumerable: true, value });
          return value;
        },
      });
    }
    return [group.identifier, operations] as const;
  });
  // SAFETY: `makeWith` fills the same groups with the same operations by the same names,
  // which `endpoint` builds here one at a time. No group of the contract is top level,
  // whose operations it would put beside the groups.
  // @ts-expect-error The loop erases each operation's types.
  const client: Effect.Success<ReturnType<typeof whole>> = Object.fromEntries(groups);
  return client;
}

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
    return onDemand(baseUrl, httpClient);
  });
