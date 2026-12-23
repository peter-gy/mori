/**
 * Renders notebooks for `notebook_render` through a gateway's render endpoint,
 * `POST /api/hosts/<id>/render`, the endpoint `mori web` serves to the web app, so an
 * agent's picture comes from the same code path as everyone else's.
 *
 * `Local.renders` serves its own gateway with a renderer in this process, and
 * `Browser.renders` calls the gateway that serves the page.
 *
 * @module
 */
import * as Api from "@mori/render/Api";
import { Context, Option, Schema } from "effect";
import type { Effect } from "effect";
import * as Failure from "./Failure.ts";
import type { Watched } from "./Hosts.ts";

/** What `notebook_render` returns: the render's metadata and its bytes in base64. */
export const Result = Schema.Struct({ ...Api.Metadata.fields, data: Schema.String });
export type Result = typeof Result.Type;

/** A `notebook_render` result, or undefined for any other value. */
export const decodeResult = (value: unknown): Result | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(Result)(value));

export interface Interface {
  /** Renders `request` on `host`, announcing the agent as `attachment`. */
  readonly render: (
    host: Watched["host"],
    request: Api.Body,
    attachment: { readonly name: string; readonly identity: string },
  ) => Effect.Effect<Api.Reply, Failure.Failure>;
}

export class Service extends Context.Service<Service, Interface>()(
  "@mori/agent/Renders",
) {}

const decodeReply = Schema.decodeUnknownOption(Api.Reply);
const decodeProblem = Schema.decodeUnknownOption(
  Schema.Struct({
    problem: Schema.Struct({ title: Schema.String, detail: Schema.String }),
    next: Schema.String,
  }),
);

/** The reply of a render endpoint, or the failure its answer describes. */
export const answered = (
  status: number,
  body: unknown,
): { readonly reply: Api.Reply } | { readonly failure: Failure.Failure } => {
  const reply = decodeReply(body);
  if (status === 200 && reply._tag === "Some") {
    return { reply: reply.value };
  }
  const problem = decodeProblem(body);
  return {
    failure:
      problem._tag === "Some"
        ? Failure.local(
            problem.value.problem.title,
            problem.value.problem.detail,
            problem.value.next,
          )
        : Failure.local(
            "The render failed",
            JSON.stringify(body),
            "Try again, or read the output with notebook_read (`output`).",
          ),
  };
};

/** The headers that announce the agent on a render's notebook stream. */
export const announce = (attachment: {
  readonly name: string;
  readonly identity: string;
}) => ({
  "marimo-attachment-kind": "agent",
  "marimo-attachment-name": attachment.name,
  "marimo-attachment-identity": attachment.identity,
});
