/**
 * Serves a toolkit to an agent built into the browser, through
 * [WebMCP](https://webmachinelearning.github.io/webmcp/)'s `document.modelContext`.
 *
 * WebMCP lets a page register tools that the browser's agent calls in the page, with
 * the person watching. {@link register} registers a toolkit's tools for as long as its
 * scope stays open, each with its own `AbortController`, so closing the scope, as
 * leaving a route does, unregisters them and the browser fires `toolchange`. A page
 * without WebMCP registers nothing. The toolkit stays the one `mori mcp` serves: a
 * tool's input schema is the one MCP advertises, its result is the JSON value MCP
 * returns, failures included, and its hints come from the tool's annotations.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import * as Tools from "@mori/agent/Tools";
 * import * as WebMcp from "@mori/agent/WebMcp";
 *
 * // In a scope that lives as long as the notebook's route.
 * const tools = WebMcp.register(Tools.toolkit, {
 *   bound: { host: "mori-sql", notebook: "n1" },
 *   offered: Effect.succeed(new Set(["runtime.run", "notebook.edit"])),
 * });
 * ```
 *
 * Everything shaped by the draft specification, from where the page finds the model
 * context to the annotation names, stays in this module.
 *
 * @module
 */
import {
  Context,
  Deferred,
  Effect,
  FiberSet,
  Layer,
  Option,
  Predicate,
  PubSub,
  Schema,
  Stream,
} from "effect";
import type { JsonSchema } from "effect";
import { Tool } from "effect/ai";
import type { Toolkit } from "effect/ai";
import * as Failure from "./Failure.ts";
import * as Instructions from "./Instructions.ts";
import * as Tools from "./Tools.ts";

/** A tool as WebMCP registers it. */
export interface Definition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema.JsonSchema;
  readonly annotations: Annotations;
  readonly execute: (
    input: Schema.JsonObject,
    options: { readonly signal: AbortSignal },
  ) => Promise<Schema.Json>;
}

/** WebMCP's hints about what a call does. */
export interface Annotations {
  readonly readOnlyHint: boolean;
  readonly untrustedContentHint: boolean;
  readonly consequentialHint: boolean;
}

/** As much of WebMCP's `ModelContext` as {@link register} uses. */
export interface ModelContext {
  readonly registerTool: (
    tool: Definition,
    options: { readonly signal: AbortSignal },
  ) => Promise<void>;
  readonly waitForToolsUntil?: ((promise: Promise<void>) => void) | undefined;
}

const isModelContext = (value: unknown): value is ModelContext =>
  Predicate.hasProperty(value, "registerTool") &&
  Predicate.isFunction(value.registerTool);

/**
 * The page's model context: `document.modelContext`, or `window.toolManager` as a
 * proposed rename calls it. Undefined in a browser without WebMCP.
 */
export const CurrentModelContext = Context.Reference<ModelContext | undefined>(
  "@mori/agent/WebMcp/CurrentModelContext",
  {
    defaultValue: () => {
      const page: unknown = typeof document === "undefined" ? undefined : document;
      const window: unknown = globalThis;
      const context = Predicate.hasProperty(page, "modelContext")
        ? page.modelContext
        : Predicate.hasProperty(window, "toolManager")
          ? window.toolManager
          : undefined;
      return isModelContext(context) ? context : undefined;
    },
  },
);

/** One call an agent made, once its result is in. */
export interface Call {
  readonly tool: string;
  readonly host: string | null;
  readonly notebook: string | null;
  /** The cells the call named or ran, by id, name, or a variable they define. */
  readonly cells: ReadonlyArray<string>;
  readonly failed: boolean;
}

/** The calls agents make through {@link register}, for a page to show. */
export class Calls extends Context.Service<Calls, PubSub.PubSub<Call>>()(
  "@mori/agent/WebMcp/Calls",
) {
  static readonly layer = Layer.effect(this, PubSub.unbounded<Call>());
}

/** The calls agents make from now on. */
export const calls: Stream.Stream<Call, never, Calls> = Stream.unwrap(
  Effect.gen(function* () {
    return Stream.fromPubSub(yield* Calls);
  }),
);

/** A step of a call that waits for the person in the page. */
export type Question =
  | {
      readonly _tag: "Delete";
      readonly host: string;
      readonly notebook: string;
    }
  | {
      readonly _tag: "Save";
      readonly host: string;
      readonly notebook: string;
      /** The host's decision-required problem, whose `current` lists the decisions. */
      readonly failure: Failure.Failure;
    };

/**
 * What the person answered: go ahead, with the result of the save they finished, or
 * decline.
 */
export type Answer =
  | { readonly _tag: "Confirmed"; readonly result: Schema.Json }
  | { readonly _tag: "Declined" };

/** Target fields a page fills in for every tool that takes them. */
export interface Bound {
  readonly host: string;
  readonly notebook?: string | undefined;
}

/** Which tools to register and how. */
export interface Options<R = never> {
  /**
   * Target fields the page fills in. Each is left out of the input schema of every tool
   * that takes it, and set on each call.
   */
  readonly bound?: Bound | undefined;
  /**
   * The operations the target advertises, read while the page holds its tools as not
   * ready. Only the tools those operations back register, with the client's own tools,
   * as `mori mcp` lists them. Defaults to every tool.
   */
  readonly offered?: Effect.Effect<ReadonlySet<string>, never, R> | undefined;
  /** The names of the tools to register. Defaults to every tool of the toolkit. */
  readonly only?: ReadonlyArray<string> | undefined;
  /**
   * Asks the person before a consequential step: deleting a notebook, or a save whose
   * host needs decisions. Without it, those steps are declined.
   */
  readonly ask?: ((question: Question) => Effect.Effect<Answer>) | undefined;
}

const Shape = Schema.Struct({
  properties: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  required: Schema.optionalKey(Schema.Array(Schema.String)),
});
const decodeShape = Schema.decodeUnknownSync(Shape);

/**
 * A tool's input schema as `mori mcp` lists it, without the `bound` fields, and the
 * values those fields take on a call.
 */
export const inputOf = (tool: Tool.Any, bound: Bound | undefined) => {
  const document = Schema.toJsonSchemaDocument(tool.parametersSchema, {
    onExcessProperty: "ignore",
  });
  const schema: JsonSchema.JsonSchema = { ...document.schema };
  if (Object.keys(document.definitions).length > 0) {
    schema.$defs = document.definitions;
  }
  const { properties = {}, required } = decodeShape(schema);
  const filled: Schema.JsonObject = Object.fromEntries(
    Object.entries(bound ?? {}).filter(
      (entry): entry is [string, string] =>
        Predicate.isString(entry[1]) && Object.hasOwn(properties, entry[0]),
    ),
  );
  if (Object.keys(filled).length > 0) {
    schema.properties = Object.fromEntries(
      Object.entries(properties).filter(([field]) => !Object.hasOwn(filled, field)),
    );
    if (required !== undefined) {
      schema.required = required.filter((field) => !Object.hasOwn(filled, field));
    }
  }
  return { schema, filled };
};

/** WebMCP's hints for a tool, from its annotations. */
export const annotationsOf = (tool: Tool.Any): Annotations => ({
  readOnlyHint: Context.get(tool.annotations, Tool.Readonly),
  untrustedContentHint: Context.get(tool.annotations, Tools.UntrustedContent),
  consequentialHint:
    Context.getOrUndefined(tool.annotations, Tool.Destructive) === true ||
    Context.get(tool.annotations, Tools.Consequential),
});

/** A tool's description, with what an agent reads at connect on guide_read's. */
const descriptionOf = (name: string, tool: Tool.Any): string => {
  const description: string = Tool.getDescription(tool) ?? name;
  return name === Tools.GuideRead.name
    ? `${description}\n\n${Instructions.connect.about}\n\n${Instructions.connect.start}`
    : description;
};

const decodeStrings = Schema.decodeUnknownOption(Schema.Array(Schema.String));
const decodeString = Schema.decodeUnknownOption(Schema.String);
const decodeChanges = Schema.decodeUnknownOption(Schema.Array(Tools.Change));
const decodeRun = Schema.decodeUnknownOption(
  Schema.Struct({
    run: Schema.Struct({
      executions: Schema.Array(
        Schema.Struct({ cell_id: Schema.NullOr(Schema.String) }),
      ),
    }),
  }),
);

/** The cells a call names in its input or ran according to its result. */
const touched = (input: Schema.JsonObject, result: Schema.Json) => {
  const named = Option.getOrElse(decodeChanges(input.changes), () => []).flatMap(
    (change) => {
      switch (change.kind) {
        case "create_cell":
          return [change.cell.id ?? change.cell.name ?? []].flat();
        case "replace_cell":
          return [change.cell.id];
        case "set_parameter":
          return change.cell === undefined ? [] : [change.cell];
        case "delete_cell":
          return [change.id];
        default:
          return [];
      }
    },
  );
  const ran = Option.match(decodeRun(result), {
    onNone: () => [],
    onSome: ({ run }) =>
      run.executions.flatMap((execution) =>
        execution.cell_id === null ? [] : [execution.cell_id],
      ),
  });
  return [
    ...new Set([
      ...Option.getOrElse(decodeStrings(input.cells), () => []),
      ...Option.toArray(decodeString(input.cell)),
      ...named,
      ...ran,
    ]),
  ];
};

/** What a call answers, and whether it failed. */
interface Outcome {
  readonly result: Schema.Json;
  readonly failed: boolean;
}

const decodeJson = Schema.decodeUnknownOption(Schema.Json);
const isDecisionRequired = (value: unknown): value is Failure.Failure =>
  Schema.is(Failure.Failure)(value) && value.problem.type.endsWith("decision-required");

const declined = (detail: string): Outcome => ({
  result: Failure.declined(detail),
  failed: true,
});

/**
 * Registers the tools of `toolkit` on the page's model context while the scope is
 * open, and unregisters each one when it closes.
 *
 * Each call runs its handler as a fiber that the call's abort signal interrupts. It
 * answers with the JSON value MCP returns, so a failure such as a precondition the
 * notebook no longer meets comes back as a value the agent reads and acts on.
 */
export const register = Effect.fnUntraced(function* <
  Tools extends Record<string, Tool.Any>,
  R = never,
>(toolkit: Toolkit.Toolkit<Tools>, options: Options<R> = {}) {
  const context = yield* CurrentModelContext;
  if (context === undefined) {
    return;
  }
  const ready = yield* Deferred.make<void>();
  context.waitForToolsUntil?.(Effect.runPromise(Deferred.await(ready)));
  yield* Effect.addFinalizer(() => Deferred.succeed(ready, undefined));

  const handled = yield* toolkit;
  const offered = options.offered === undefined ? undefined : yield* options.offered;
  const published = yield* Effect.serviceOption(Calls);
  const run =
    yield* FiberSet.makeRuntimePromise<Tool.HandlerServices<Tools[keyof Tools]>>();
  const ask =
    options.ask ?? ((): Effect.Effect<Answer> => Effect.succeed({ _tag: "Declined" }));

  const handle = (name: keyof Tools & string, params: Schema.JsonObject) =>
    handled.handle(name, params).pipe(
      Effect.flatMap(Stream.runLast),
      Effect.map((last): Outcome =>
        Option.match(last, {
          onNone: () => ({ result: null, failed: true }),
          onSome: (value) => ({
            result: Option.getOrNull(decodeJson(value.encodedResult)),
            failed: value.isFailure,
          }),
        }),
      ),
      Effect.catch((error) =>
        Effect.succeed<Outcome>({
          result: Failure.local(
            "The parameters do not match the tool",
            String(error),
            "Read the tool's input schema and call it again.",
          ),
          failed: true,
        }),
      ),
    );

  const confirmed = Effect.fnUntraced(function* (
    tool: Tool.Any,
    name: keyof Tools & string,
    params: Schema.JsonObject,
  ) {
    const host = Option.getOrElse(decodeString(params.host), () => "");
    const notebook = Option.getOrElse(decodeString(params.notebook), () => "");
    if (Context.getOrUndefined(tool.annotations, Tool.Destructive) === true) {
      const answer = yield* ask({ _tag: "Delete", host, notebook });
      return answer._tag === "Declined"
        ? declined(`The person kept ${notebook}.`)
        : yield* handle(name, params);
    }
    const outcome = yield* handle(name, params);
    if (name !== Tools.NotebookSave.name || !isDecisionRequired(outcome.result)) {
      return outcome;
    }
    const answer = yield* ask({
      _tag: "Save",
      host,
      notebook,
      failure: outcome.result,
    });
    return answer._tag === "Declined"
      ? declined(`The person left ${notebook} unsaved.`)
      : { result: answer.result, failed: false };
  });

  const names: ReadonlyArray<keyof Tools & string> = Object.keys(toolkit.tools);
  for (const name of names) {
    const tool: Tool.Any = toolkit.tools[name];
    if (
      (options.only !== undefined && !options.only.includes(name)) ||
      (offered !== undefined && !Tools.offers(name, offered))
    ) {
      continue;
    }
    const { schema, filled } = inputOf(tool, options.bound);
    const controller = yield* Effect.acquireRelease(
      Effect.sync(() => new AbortController()),
      (controller) => Effect.sync(() => controller.abort()),
    );
    const definition: Definition = {
      name,
      description: descriptionOf(name, tool),
      inputSchema: schema,
      annotations: annotationsOf(tool),
      execute: (input, { signal }) => {
        const params: Schema.JsonObject = Object.fromEntries([
          ...Object.entries(input),
          ...Object.entries(filled),
        ]);
        return run(
          Effect.gen(function* () {
            const { result, failed } = yield* confirmed(tool, name, params);
            if (Option.isSome(published)) {
              yield* PubSub.publish(published.value, {
                tool: name,
                host: Option.getOrNull(decodeString(params.host)),
                notebook: Option.getOrNull(decodeString(params.notebook)),
                cells: touched(params, result),
                failed,
              });
            }
            return result;
          }),
          { signal },
        );
      },
    };
    // The promise settles only when the registration ends, rejecting with the abort
    // reason, so only a refusal before that is worth reporting.
    context
      .registerTool(definition, { signal: controller.signal })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          void run(Effect.logWarning(`WebMCP refused ${name}`, error));
        }
      });
  }
  yield* Deferred.succeed(ready, undefined);
});
