/**
 * How the agent asks a host for each operation of the contract, and how a refusal reads.
 *
 * {@link onHost} and {@link onNotebook} hold one function for every operation that
 * `Tools` gives a tool, by operation id. A handler gets the ones its tool's variant
 * declares and no client, so a request it did not declare does not compile. A read that
 * got no answer changed nothing. A mutation that got none, or a 5xx, may have been
 * applied, and its failure says so. A request ends with the budget of the call that made
 * it, so an agent hears that much before its client gives up on the call.
 *
 * @module
 */
import * as Problems from "@marimo-team/host-protocol/Problems";
import type {
  Client,
  NotebookClient,
  Result as Reply,
  SetConfigurationPayload,
} from "@mori/clients/Client";
import { mayHaveRun } from "@mori/clients/Mutations";
import { StaleBindingProblem } from "@mori/protocol/Bindings";
import { StaleRelationProblem } from "@mori/protocol/Relations";
import * as Sql from "@mori/protocol/Sql";
import * as Values from "@mori/protocol/Values";
import { Effect, Predicate, Schema } from "effect";
import * as Failure from "./Failure.ts";
import * as Runs from "./Runs.ts";

const json = Schema.decodeUnknownSync(Schema.Json);

const isProblem = Schema.is(
  Schema.Struct({ type: Schema.String, title: Schema.String, status: Schema.Number }),
);

/** What the host holds now, when a problem says. */
const current = (error: unknown): Schema.Json => {
  if (Schema.is(Problems.PreconditionFailedProblem)(error)) {
    const { index, cell, document } = error;
    return json({
      index,
      cell:
        cell === null
          ? null
          : { id: cell.id, name: cell.name, etag: cell.etag, code: cell.code },
      order_etag: document.order_etag,
      app_config_etag: document.app_config_etag,
    });
  }
  if (Schema.is(Problems.DecisionRequiredProblem)(error)) {
    return json(error.decisions);
  }
  if (Schema.is(StaleBindingProblem)(error)) {
    return json(error.binding);
  }
  if (
    Schema.is(StaleRelationProblem)(error) ||
    Schema.is(Sql.StaleCatalogRelationProblem)(error)
  ) {
    return json({ revision: error.revision });
  }
  return null;
};

/** The host's problem as a failure, or undefined for an error that is no problem. */
const refusal = (error: unknown): Failure.Failure | undefined =>
  isProblem(error)
    ? Failure.fromProblem(
        {
          type: error.type,
          title: error.title,
          status: error.status,
          detail:
            Predicate.hasProperty(error, "detail") && Predicate.isString(error.detail)
              ? error.detail
              : undefined,
        },
        current(error),
      )
    : undefined;

const unread = (error: unknown) => refusal(error) ?? Failure.unreachable(error);

type Send<A, P> = (signal: AbortSignal) => Promise<Reply<A, P>>;

/** The client refused to build a request, so none went out. */
class Unsendable extends Schema.TaggedError<Unsendable>()("@mori/agent/Unsendable", {
  message: Schema.String,
}) {}

const late = () => new Error("The host did not answer in the time this call has.");

/** Asks for a change, and answers the reply with the key the host took it under. */
const change = <A, P>(send: Send<A, P>) =>
  Runs.answered(
    Effect.tryPromise({
      try: (signal) => {
        try {
          return send(signal);
        } catch (error) {
          throw new Unsendable({
            message: error instanceof Error ? error.message : String(error),
          });
        }
      },
      catch: (error) =>
        Schema.is(Unsendable)(error)
          ? Failure.local(
              "The request is not valid",
              error.message,
              "Change it as the detail says and call again.",
            )
          : Failure.unknown(error),
    }),
    () => Failure.unknown(late()),
  ).pipe(
    Effect.flatMap((result) => {
      if (result.ok) {
        return Effect.succeed({ data: result.data, requestId: result.requestId });
      }
      const failure = unread(result.problem);
      return Effect.fail(
        mayHaveRun(failure.problem.status)
          ? Failure.uncertain(failure.problem)
          : failure,
      );
    }),
  );

const mutate = <A, P>(send: Send<A, P>) => Effect.map(change(send), ({ data }) => data);

const ask = <A, P>(send: Send<A, P>) =>
  Runs.answered(Effect.tryPromise({ try: send, catch: Failure.unreachable }), () =>
    Failure.unreachable(late()),
  ).pipe(
    Effect.flatMap((result) =>
      result.ok ? Effect.succeed(result.data) : Effect.fail(unread(result.problem)),
    ),
  );

const read = <A, E>(effect: Effect.Effect<A, E>) =>
  Runs.answered(Effect.mapError(effect, unread), () => Failure.unreachable(late()));

/** Reads an answer whose body is no JSON reply, such as a file. */
const body = <E>(effect: Effect.Effect<Response, E>) =>
  Effect.flatMap(read(effect), (response) =>
    response.ok
      ? Effect.succeed(response)
      : Effect.flatMap(
          Effect.tryPromise({ try: () => response.json(), catch: Failure.unreachable }),
          (problem) => Effect.fail(unread(problem)),
        ),
  );

/** The operations on a host's projects. */
export const onHost = (client: Client) => ({
  "notebook.create": (request: Parameters<Client["createNotebook"]>[0]) =>
    mutate((signal) => client.createNotebook(request, { signal })),
  "mori.sql.sources": (project: string) =>
    ask((signal) => client.sqlSources(project, { signal })),
  "mori.sql.join": (project: string, left: string, right: string) =>
    mutate((signal) => client.sqlJoin(project, left, right, { signal })),
  "mori.files.formats": (project: string) =>
    ask((signal) => client.fileFormats(project, { signal })),
  "mori.files.import": (project: string, filename: string, bytes: Uint8Array) =>
    mutate((signal) => client.importFile(project, filename, bytes, { signal })),
});

/** The operations on one notebook. */
export const onNotebook = (client: NotebookClient) => ({
  "notebook.edit": (changes: Parameters<NotebookClient["edit"]>[0]) =>
    change((signal) => client.edit(changes, { signal })),
  "notebook.save": (etag: string, decisions?: Readonly<Record<string, string>>) =>
    mutate((signal) =>
      client.save({
        signal,
        ifMatch: `"${etag}"`,
        ...(decisions && { decisions: { ...decisions } }),
      }),
    ),
  "notebook.update": (request: Parameters<NotebookClient["update"]>[0]) =>
    mutate((signal) => client.update(request, { signal })),
  "notebook.open": () => mutate((signal) => client.open({ signal })),
  "notebook.delete": () => mutate((signal) => client.delete({ signal })),
  "notebook.emit": (payload: Parameters<NotebookClient["emit"]>[0]) =>
    mutate((signal) => client.emit(payload, { signal })),
  "notebook.extensions.breakpoints.replace": (
    lines: Readonly<Record<string, ReadonlyArray<number>>>,
  ) => mutate((signal) => client.replaceBreakpoints(lines, { signal })),
  "notebook.extensions.configuration.set": (payload: SetConfigurationPayload) =>
    mutate((signal) => client.setConfiguration(payload, { signal })),
  "runtime.start": (decisions?: Readonly<Record<string, string>>) =>
    mutate((signal) =>
      client.start({ signal, ...(decisions && { decisions: { ...decisions } }) }),
    ),
  "runtime.stop": () => mutate((signal) => client.stop({ signal })),
  "runtime.restart": () => mutate((signal) => client.restart({ signal })),
  "runtime.interrupt": () => mutate((signal) => client.interrupt({ signal })),
  "runtime.cancel": (runId: string) =>
    mutate((signal) => client.cancel({ runId, signal })),
  "runtime.run": (cells: Parameters<NotebookClient["run"]>[0]["cells"]) =>
    mutate((signal) => client.run({ cells, signal })),
  "runtime.execute": (code: string) =>
    mutate((signal) => client.execute({ code, signal })),
  "input.reply": (id: string, value: string) =>
    mutate((signal) => client.input(id, { value }, { signal })),
  "mori.notebook.configure": (request: Parameters<NotebookClient["configure"]>[0]) =>
    mutate((signal) => client.configure(request, { signal })),
  "mori.binding.commit": (
    id: string,
    commit: Parameters<NotebookClient["commitBinding"]>[1],
  ) => change((signal) => client.commitBinding(id, commit, { signal })),
  "mori.cell.try": (id: string, attempt: Parameters<NotebookClient["try"]>[1]) =>
    change((signal) => client.try(id, attempt, { signal })),
  "mori.result.solve": (question: Parameters<NotebookClient["solve"]>[0]) =>
    read(client.solve(question)),
  "mori.output.read": (...input: Parameters<NotebookClient["readOutput"]>) =>
    read(client.readOutput(...input)),
  "mori.value.read": (
    name: string,
    revision: Parameters<NotebookClient["readValue"]>[1],
  ) =>
    body(
      client.readValue(
        name,
        revision,
        `${Values.mediaTypes.json}, ${Values.mediaTypes.arrow};q=0.9`,
      ),
    ),
  "mori.relation.query": (...input: Parameters<NotebookClient["queryRelation"]>) =>
    read(client.queryRelation(...input)),
  "mori.relation.export": (...input: Parameters<NotebookClient["exportRelation"]>) =>
    body(client.exportRelation(...input)),
  "mori.sql.catalog": () => ask((signal) => client.sqlCatalog({ signal })),
  "mori.sql.catalog.query": (query: Parameters<NotebookClient["querySqlCatalog"]>[0]) =>
    read(client.querySqlCatalog(query)),
  "mori.sql.preview": (code: string) =>
    ask((signal) => client.previewSqlDraft(code, { signal })),
  "mori.sql.selection": (...input: Parameters<NotebookClient["sqlSelectionQuery"]>) =>
    read(client.sqlSelectionQuery(...input)),
});

/** Every operation on a host, by id. */
export type HostOperations = ReturnType<typeof onHost>;

/** Every operation on a notebook, by id. */
export type NotebookOperations = ReturnType<typeof onNotebook>;

/** The id of an operation a tool can ask for. */
export type Id = keyof HostOperations | keyof NotebookOperations;

const scratch = "Add a cell that does it, run it, and delete it when you are done.";

/** Another way to the same end, for the operations that have one. */
const instead: Partial<Record<Id, string>> = {
  "runtime.execute": scratch,
  "mori.sql.catalog": scratch,
  "mori.sql.catalog.query": scratch,
  "mori.sql.preview": scratch,
  "mori.value.read":
    "Read what the cell that binds it shows with notebook_read (`cells`).",
  "mori.relation.query":
    "Read the rows the cell shows with notebook_read (`cells`), or select fewer in a new cell.",
  "mori.relation.export": "Page the rows with data_query (`table`).",
  "mori.binding.commit": "Change the value in the cell's code with notebook_edit.",
  "mori.cell.try": "Leave out `try`, and `run` the edit.",
};

/** Refuses an operation a notebook does not permit, before asking. */
export const refused = (
  notebook: string,
  operations: ReadonlyArray<Id>,
): Failure.Failure =>
  Failure.local(
    "Not permitted",
    `${notebook} does not permit ${operations.join(" or ")}.`,
    [
      ...operations.flatMap((id) => instead[id] ?? []).slice(0, 1),
      "notebook_read lists every job this notebook goes `without`.",
    ].join(" "),
  );
