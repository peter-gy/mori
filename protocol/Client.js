import { Effect } from "effect";
import { HttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { ClientApi, decodeUnknownProblem } from "./Contract.js";
import { Schemas } from "./Schemas.js";
import { StaleBindingProblem } from "./extensions/bindings.js";
import { StaleRelationProblem } from "./extensions/relations.js";
import { StaleCatalogRelationProblem } from "./extensions/sql.js";
import { NotAcceptableProblem, StaleRevisionProblem } from "./extensions/values.js";
const knownProblems = new Set([
    ...Schemas.Problem.members.map((problem) => problem.fields.type.schema.literal),
    StaleBindingProblem.fields.type.schema.literal,
    StaleRelationProblem.fields.type.schema.literal,
    StaleCatalogRelationProblem.fields.type.schema.literal,
    NotAcceptableProblem.fields.type.schema.literal,
    StaleRevisionProblem.fields.type.schema.literal,
]);
/** The client Effect derives from the whole contract at once. */
const whole = (baseUrl, httpClient) => HttpApiClient.makeWith(ClientApi, { baseUrl, httpClient });
/**
 * A client whose operations are each built the first time someone calls them.
 *
 * Building one compiles the schemas of its request and of every answer. The contract has
 * some fifty operations and a caller uses a few, so building all of them would take
 * longer than what the caller came for.
 */
function onDemand(baseUrl, httpClient) {
    const groups = Object.values(ClientApi.groups).map((group) => {
        const operations = {};
        for (const { identifier } of Object.values(group.endpoints)) {
            Object.defineProperty(operations, identifier, {
                configurable: true,
                enumerable: true,
                get: () => {
                    const value = Effect.runSync(HttpApiClient.endpoint(ClientApi, {
                        group: group.identifier,
                        endpoint: identifier,
                        baseUrl,
                        httpClient,
                    }));
                    Object.defineProperty(operations, identifier, { enumerable: true, value });
                    return value;
                },
            });
        }
        return [group.identifier, operations];
    });
    // SAFETY: `makeWith` fills the same groups with the same operations by the same names,
    // which `endpoint` builds here one at a time. No group of the contract is top level,
    // whose operations it would put beside the groups.
    // @ts-expect-error The loop erases each operation's types.
    const client = Object.fromEntries(groups);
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
export const make = (baseUrl, token) => Effect.gen(function* () {
    const httpClient = (yield* HttpClient.HttpClient).pipe(HttpClient.mapRequest((request) => {
        const headers = request.url.endsWith("/events")
            ? HttpClientRequest.setHeader(request, "accept", "text/event-stream")
            : request;
        return token === undefined
            ? headers
            : HttpClientRequest.bearerToken(headers, token);
    }), HttpClient.transformResponse(Effect.flatMap(Effect.fnUntraced(function* (response) {
        if (response.request.headers.accept !== "text/event-stream" &&
            response.status >= 400 &&
            response.status < 600 &&
            response.headers["content-type"]?.split(";", 1)[0]?.trim() ===
                "application/problem+json") {
            const problem = yield* decodeUnknownProblem(yield* response.json);
            if (!knownProblems.has(problem.type)) {
                if (problem.status !== response.status) {
                    return yield* Effect.fail(new HttpClientError.HttpClientError({
                        reason: new HttpClientError.DecodeError({
                            request: response.request,
                            response,
                            description: "The problem status does not match the HTTP response.",
                        }),
                    }));
                }
                return yield* Effect.fail(problem);
            }
        }
        return response;
    }))));
    return onDemand(baseUrl, httpClient);
});
