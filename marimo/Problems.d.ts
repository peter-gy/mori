/** The problems a host answers with, as RFC 9457 problem details. */
import { Schema } from "effect";
import { HttpApiError } from "effect/http-api";
export declare const DecisionOption: Schema.Struct<{
    readonly id: Schema.String;
    readonly label: Schema.String;
}>;
export declare const Decision: Schema.Struct<{
    readonly id: Schema.String;
    readonly prompt: Schema.String;
    readonly options: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly label: Schema.String;
    }>>;
}>;
declare const InvalidRequestProblem_base: HttpApiError.ProblemClass<InvalidRequestProblem, "InvalidRequestProblem", "urn:marimo:problem:invalid-request", 400, {}, {}>;
export declare class InvalidRequestProblem extends InvalidRequestProblem_base {
}
declare const UnauthorizedProblem_base: HttpApiError.ProblemClass<UnauthorizedProblem, "UnauthorizedProblem", "urn:marimo:problem:unauthorized", 401, {}, {}>;
export declare class UnauthorizedProblem extends UnauthorizedProblem_base {
}
declare const ForbiddenProblem_base: HttpApiError.ProblemClass<ForbiddenProblem, "ForbiddenProblem", "urn:marimo:problem:forbidden", 403, {}, {}>;
export declare class ForbiddenProblem extends ForbiddenProblem_base {
}
declare const NotFoundProblem_base: HttpApiError.ProblemClass<NotFoundProblem, "NotFoundProblem", "urn:marimo:problem:not-found", 404, {}, {}>;
export declare class NotFoundProblem extends NotFoundProblem_base {
}
declare const MethodNotAllowedProblem_base: HttpApiError.ProblemClass<MethodNotAllowedProblem, "MethodNotAllowedProblem", "urn:marimo:problem:method-not-allowed", 405, {}, {}>;
export declare class MethodNotAllowedProblem extends MethodNotAllowedProblem_base {
}
declare const ConflictProblem_base: HttpApiError.ProblemClass<ConflictProblem, "ConflictProblem", "urn:marimo:problem:conflict", 409, {}, {}>;
export declare class ConflictProblem extends ConflictProblem_base {
}
declare const NoRuntimeProblem_base: HttpApiError.ProblemClass<NoRuntimeProblem, "NoRuntimeProblem", "urn:marimo:problem:no-runtime", 409, {}, {}>;
export declare class NoRuntimeProblem extends NoRuntimeProblem_base {
}
declare const DecisionRequiredProblem_base: HttpApiError.ProblemClass<DecisionRequiredProblem, "DecisionRequiredProblem", "urn:marimo:problem:decision-required", 409, {
    readonly decisions: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly prompt: Schema.String;
        readonly options: Schema.$Array<Schema.Struct<{
            readonly id: Schema.String;
            readonly label: Schema.String;
        }>>;
    }>>;
}, {}>;
export declare class DecisionRequiredProblem extends DecisionRequiredProblem_base {
}
declare const PreconditionFailedProblem_base: HttpApiError.ProblemClass<PreconditionFailedProblem, "PreconditionFailedProblem", "urn:marimo:problem:precondition-failed", 412, {
    readonly index: Schema.Number;
    readonly cell: Schema.NullOr<Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "CellId">;
        readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
        readonly code: Schema.NullOr<Schema.String>;
        readonly name: Schema.String;
        readonly config: Schema.Struct<{
            readonly column: Schema.NullOr<Schema.Number>;
            readonly disabled: Schema.Boolean;
            readonly hide_code: Schema.Boolean;
            readonly expand_output: Schema.Boolean;
        }>;
        readonly etag: Schema.brand<Schema.String, "Etag">;
        readonly code_fingerprint: Schema.brand<Schema.String, "CodeFingerprint">;
        readonly version: Schema.Number;
    }>>;
    readonly document: Schema.Struct<{
        readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
        readonly order: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
        readonly app_config: Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>;
        readonly etag: Schema.brand<Schema.String, "Etag">;
        readonly saved_etag: Schema.NullOr<Schema.brand<Schema.String, "Etag">>;
        readonly order_etag: Schema.brand<Schema.String, "Etag">;
        readonly app_config_etag: Schema.brand<Schema.String, "Etag">;
        readonly version: Schema.Number;
    }>;
}, {}>;
export declare class PreconditionFailedProblem extends PreconditionFailedProblem_base {
}
declare const InternalProblem_base: HttpApiError.ProblemClass<InternalProblem, "InternalProblem", "urn:marimo:problem:internal", 500, {}, {}>;
export declare class InternalProblem extends InternalProblem_base {
}
declare const UnsupportedOperationProblem_base: HttpApiError.ProblemClass<UnsupportedOperationProblem, "UnsupportedOperationProblem", "urn:marimo:problem:unsupported-operation", 501, {}, {}>;
export declare class UnsupportedOperationProblem extends UnsupportedOperationProblem_base {
}
export declare const Common: Schema.Union<readonly [typeof InvalidRequestProblem, typeof ForbiddenProblem, typeof NotFoundProblem, typeof InternalProblem]>;
export declare const Mutation: Schema.Union<readonly [typeof InvalidRequestProblem, typeof ForbiddenProblem, typeof NotFoundProblem, typeof InternalProblem, typeof ConflictProblem, typeof UnsupportedOperationProblem]>;
/** Every problem this version defines. `type` tells them apart. */
export declare const Problem: Schema.Union<readonly [typeof InvalidRequestProblem, typeof UnauthorizedProblem, typeof ForbiddenProblem, typeof NotFoundProblem, typeof MethodNotAllowedProblem, typeof ConflictProblem, typeof NoRuntimeProblem, typeof DecisionRequiredProblem, typeof PreconditionFailedProblem, typeof InternalProblem, typeof UnsupportedOperationProblem]>;
/** The members every problem has, for a type this version does not define. */
export declare const UnknownProblem: Schema.StructWithRest<Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Number;
    readonly detail: Schema.optionalKey<Schema.String>;
}>, readonly [Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>]>;
export {};
