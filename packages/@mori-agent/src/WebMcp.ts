/**
 * Serves a toolkit to an agent built into the browser, through
 * [WebMCP](https://webmachinelearning.github.io/webmcp/).
 *
 * WebMCP lets a page register tools that the browser's agent calls in the page, with
 * the person watching. {@link register} registers a toolkit's tools for as long as its
 * scope stays open, each with its own `AbortController`, so closing the scope, as
 * leaving a route does, unregisters them and the browser fires `toolchange`. A page
 * without WebMCP registers nothing.
 *
 * Supports both the latest W3C `window.toolManager` (`ToolManagerTool` with
 * `naturalLanguageProperties`, `title`, `inputSchema`, `outputSchema`, `annotations`)
 * and current Chromium / `@w3c/webmcp-polyfill` `document.modelContext` /
 * `navigator.modelContext` flat registrations. Everything shaped by the WebMCP
 * specification stays encapsulated in this module.
 *
 * @example
 * ```ts
 * import { Stream } from "effect";
 * import * as Tools from "@mori/agent/Tools";
 * import * as WebMcp from "@mori/agent/WebMcp";
 *
 * // In a scope that lives as long as the notebook's route.
 * const tools = WebMcp.register(Tools.toolkit, {
 *   bound: { host: "mori-sql", notebook: "n1" },
 *   offered: Stream.succeed(new Set(["runtime.run", "notebook.edit"])),
 * });
 * ```
 *
 * @module
 */
import * as Edit from "@mori/clients/Edit";
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  FiberSet,
  Option,
  Predicate,
  PubSub,
  Schema,
  Scope,
  Stream,
} from "effect";
import type { JsonSchema } from "effect";
import { Tool } from "effect/ai";
import type { Toolkit } from "effect/ai";
import { Calls } from "./Calls.ts";
import * as Failure from "./Failure.ts";
import * as Instructions from "./Instructions.ts";
import * as Tools from "./Tools.ts";

/** WebMCP's hints about what a call does. */
export interface Annotations {
  readonly readOnlyHint: boolean;
  readonly untrustedContentHint: boolean;
  readonly consequentialHint: boolean;
}

/** Natural-language metadata carried by W3C `ToolManagerTool`. */
export interface NaturalLanguageProperties {
  readonly title: string;
  readonly description: string;
  readonly inputSchema: JsonSchema.JsonSchema;
  readonly outputSchema: JsonSchema.JsonSchema;
  readonly annotations: Annotations;
}

/** A tool callback executed by WebMCP. */
export type Execute = (
  input: Schema.JsonObject,
  options?: { readonly signal: AbortSignal },
) => Promise<Schema.Json>;

/** A tool registered on `document.modelContext` / `navigator.modelContext`. */
export interface Definition {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: JsonSchema.JsonSchema;
  readonly outputSchema: JsonSchema.JsonSchema;
  readonly annotations: Annotations;
  /**
   * Runs a call. The browser passes the call's abort signal in `options`, which
   * Chrome 149 leaves out, so a call there runs until it ends.
   */
  readonly execute: Execute;
}

/** A tool registered on W3C `window.toolManager`. */
export interface ToolManagerTool {
  readonly name: string;
  readonly naturalLanguageProperties: NaturalLanguageProperties;
  readonly execute: Execute;
}

/** As much of `document.modelContext` / `navigator.modelContext` as {@link register} uses. */
export interface ModelContext {
  /**
   * Registers `tool` until `signal` aborts. The draft specification returns a promise
   * that settles once the tool is registered, or rejects when the browser refuses it.
   * Chrome 149 returns nothing and throws instead.
   */
  readonly registerTool: (
    tool: Definition,
    options: { readonly signal: AbortSignal },
  ) => Promise<void> | undefined;
  readonly waitForToolsUntil?: ((promise: Promise<void>) => void) | undefined;
}

/** As much of W3C `window.toolManager` as {@link register} uses. */
export interface ToolManager {
  readonly registerTool: (
    tool: ToolManagerTool,
    options: { readonly signal: AbortSignal },
  ) => Promise<void> | undefined;
  readonly waitForToolsUntil?: ((promise: Promise<void>) => void) | undefined;
}

/** The active browser WebMCP registration target, if any. */
export type Provider =
  | { readonly kind: "toolManager"; readonly manager: ToolManager }
  | { readonly kind: "modelContext"; readonly context: ModelContext };

const isToolManager = (value: unknown): value is ToolManager =>
  Predicate.hasProperty(value, "registerTool") &&
  Predicate.isFunction(value.registerTool);

const isModelContext = (value: unknown): value is ModelContext =>
  Predicate.hasProperty(value, "registerTool") &&
  Predicate.isFunction(value.registerTool);

const toolManagerOf = (holder: unknown): ToolManager | undefined =>
  Predicate.hasProperty(holder, "toolManager") && isToolManager(holder.toolManager)
    ? holder.toolManager
    : undefined;

const contextOf = (holder: unknown): ModelContext | undefined =>
  Predicate.hasProperty(holder, "modelContext") && isModelContext(holder.modelContext)
    ? holder.modelContext
    : undefined;

const detectProvider = (): Provider | undefined => {
  const manager = toolManagerOf(typeof window === "undefined" ? undefined : window);
  if (manager !== undefined) {
    return { kind: "toolManager", manager };
  }
  const context =
    contextOf(typeof document === "undefined" ? undefined : document) ??
    contextOf(typeof navigator === "undefined" ? undefined : navigator);
  return context === undefined ? undefined : { kind: "modelContext", context };
};

/**
 * The page's WebMCP provider: W3C `window.toolManager` when available, otherwise
 * `document.modelContext` (Chrome 153+ / `@w3c/webmcp-polyfill`) or
 * `navigator.modelContext` (Chrome 149). Undefined in a browser without WebMCP.
 */
export const CurrentProvider = Context.Reference<Provider | undefined>(
  "@mori/agent/WebMcp/CurrentProvider",
  { defaultValue: detectProvider },
);

/** Convenience helper for tests injecting a `ModelContext` mock. */
export const modelContext = (context: ModelContext): Provider => ({
  kind: "modelContext",
  context,
});

/** Convenience helper for tests injecting a W3C `ToolManager` mock. */
export const toolManager = (manager: ToolManager): Provider => ({
  kind: "toolManager",
  manager,
});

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
    }
  | {
      readonly _tag: "Run";
      readonly host: string;
      readonly notebook: string;
      /**
       * The cells the call names, as the caller wrote them. The page asks the person
       * when one of them is manual, such as an HTTP POST, or names no cell it knows,
       * and confirms at once otherwise.
       */
      readonly cells: ReadonlyArray<string>;
    }
  | {
      readonly _tag: "Execute";
      readonly host: string;
      readonly notebook: string;
      /**
       * The scratch code `notebook_execute` runs. The page asks the person when
       * such code may change something outside the notebook, as an HTTP POST does.
       */
      readonly code: string;
    };

/**
 * What the person answered: go ahead, with the result of the save they finished, or
 * decline.
 */
export type Answer =
  | { readonly _tag: "Confirmed"; readonly result: Schema.Json }
  | { readonly _tag: "Declined" };

/** Target fields a page fills in for every notebook-scoped tool. */
export interface Bound {
  readonly host: string;
  readonly notebook?: string | undefined;
}

/** Which tools to register and how. */
export interface Options<R = never> {
  /**
   * Target fields the page fills in. Required target fields (`host`, `notebook`) are
   * omitted from the tool's input schema and filled on each call. Optional discovery
   * filters (such as `catalog`'s optional `host` and `notebook`) stay in the schema so
   * discovery tools keep their full contract.
   */
  readonly bound?: Bound | undefined;
  /**
   * The operations the target advertises, each time the set changes. Only the tools
   * those operations back register, with the client's own tools, as `mori mcp` lists
   * them. The page holds its tools as not ready until the first set arrives, and each
   * later set registers the tools it adds and unregisters the ones it drops, leaving
   * the rest and their calls alone. Defaults to every tool.
   */
  readonly offered?: Stream.Stream<ReadonlySet<string>, never, R> | undefined;
  /** The names of the tools to register. Defaults to every tool of the toolkit. */
  readonly only?: ReadonlyArray<string> | undefined;
  /**
   * Asks the person before a consequential step: deleting a notebook, a save whose
   * host needs decisions, a run that names cells (which the page lets through unless
   * one is manual or unknown), or scratch code that may change something outside the
   * notebook. Without it, deletes and such saves are declined, and runs go ahead.
   */
  readonly ask?: ((question: Question) => Effect.Effect<Answer>) | undefined;
}

const Shape = Schema.Struct({
  properties: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  required: Schema.optionalKey(Schema.Array(Schema.String)),
});
const decodeShape = Schema.decodeUnknownSync(Shape);

/**
 * Fields that only the person in the page answers, by tool. A save's `decisions`
 * choose how a file conflict ends, so the page asks the person and saves with their
 * choice rather than the caller's.
 */
const personal: ReadonlyMap<Tool.Any, ReadonlyArray<string>> = new Map([
  [Tools.NotebookSave, ["decisions"]],
]);

/** Default JSON output schema for tools returning JSON objects. */
const defaultOutputSchema: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: true,
};

/**
 * A tool's input schema as `mori mcp` lists it, without required `bound` target fields
 * and the fields only the person answers, the values those bound fields take on a call,
 * and the fields stripped from incoming caller inputs.
 */
export const inputOf = (tool: Tool.Any, bound: Bound | undefined) => {
  const schema: JsonSchema.JsonSchema = { ...Tools.inputSchema(tool) };
  const { properties = {}, required = [] } = decodeShape(schema);
  const requiredSet = new Set(required);
  // Only bind required target fields so optional discovery filters on `catalog` stay intact.
  const filled: Schema.JsonObject = Object.fromEntries(
    Object.entries(bound ?? {}).filter(
      (entry): entry is [string, string] =>
        Predicate.isString(entry[1]) &&
        Object.hasOwn(properties, entry[0]) &&
        requiredSet.has(entry[0]),
    ),
  );
  const withheld = new Set([
    ...Object.keys(filled),
    ...(personal.get(tool) ?? []).filter((field) => Object.hasOwn(properties, field)),
  ]);
  if (withheld.size > 0) {
    schema.properties = Object.fromEntries(
      Object.entries(properties).filter(([field]) => !withheld.has(field)),
    );
    schema.required = required.filter((field) => !withheld.has(field));
  }
  return { schema, filled, withheld };
};

/**
 * WebMCP's hints for a tool, from its annotations.
 *
 * Every result carries text that a notebook's author or its host wrote, such as cell
 * names, code, outputs, values, guides, and the details of a host's problem, so every
 * tool hints that its content is untrusted. A call is consequential when it can remove
 * what nothing gives back, or run code that reaches past the notebook.
 */
export const annotationsOf = (tool: Tool.Any): Annotations => ({
  readOnlyHint: Context.get(tool.annotations, Tool.Readonly),
  untrustedContentHint: true,
  consequentialHint:
    Context.get(tool.annotations, Tool.Destructive) ||
    Context.get(tool.annotations, Tool.OpenWorld),
});

/** Human-facing tool title for native WebMCP UI. */
const titleOf = (name: string, tool: Tool.Any): string =>
  Context.getOrUndefined(tool.annotations, Tool.Title) ?? name;

/** A tool's description, with connect guidance attached to `catalog`. */
const descriptionOf = (name: string, tool: Tool.Any): string => {
  const description: string = Tool.getDescription(tool) ?? name;
  return name === Tools.Catalog.name
    ? `${description}\n\n${Instructions.connect.about}\n\n${Instructions.connect.start}`
    : description;
};

const decodeStrings = Schema.decodeUnknownOption(Schema.Array(Schema.String));
const decodeString = Schema.decodeUnknownOption(Schema.String);

/** The parts of a call that name cells, and the job a tool with several does. */
const Named = Schema.Struct({
  cells: Schema.optionalKey(Schema.Array(Schema.String)),
  view: Schema.optionalKey(
    Schema.Struct({ cells: Schema.optionalKey(Schema.Array(Schema.String)) }),
  ),
  show: Schema.optionalKey(Schema.Struct({ cell: Schema.optionalKey(Schema.String) })),
  edit: Schema.optionalKey(
    Schema.Struct({ changes: Schema.optionalKey(Schema.Array(Edit.Change)) }),
  ),
  action: Schema.optionalKey(Schema.Struct({ kind: Schema.String })),
});
const decodeNamed = Schema.decodeUnknownOption(Named);
const namedIn = (input: Schema.JsonObject): typeof Named.Type =>
  Option.getOrElse(decodeNamed(input), () => ({}));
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
  const { cells = [], view, show, edit } = namedIn(input);
  const changed = (edit?.changes ?? []).flatMap((change) => {
    switch (change.kind) {
      case "create_cell":
        return [change.cell.id ?? change.cell.name ?? []].flat();
      case "replace_cell":
        return [change.cell.id];
      case "set_parameter":
        return [change.cell];
      case "delete_cell":
        return [change.id];
      default:
        return [];
    }
  });
  const ran = Option.match(decodeRun(result), {
    onNone: () => [],
    onSome: ({ run }) =>
      run.executions.flatMap((execution) =>
        execution.cell_id === null ? [] : [execution.cell_id],
      ),
  });
  return [
    ...new Set([
      ...cells,
      ...(view?.cells ?? []),
      ...(show?.cell === undefined ? [] : [show.cell]),
      ...changed,
      ...ran,
    ]),
  ];
};

/** Whether a catalog call asks for a guide and names no target. */
const asksGuide = Schema.is(
  Schema.Struct({
    host: Schema.optionalKey(Schema.Never),
    show: Schema.Struct({
      kind: Schema.Literal("guide"),
      notebook: Schema.optionalKey(Schema.Never),
    }),
  }),
);

/** The catalog call for the guide of what the page shows. */
const guideHere = ({ host, notebook }: Bound): Schema.JsonObject => ({
  host,
  show: notebook === undefined ? { kind: "guide" } : { kind: "guide", notebook },
});

const isFailure = Schema.is(Failure.Failure);
const isDecisionRequired = (value: unknown): value is Failure.Failure =>
  isFailure(value) && value.problem.type.endsWith("decision-required");

const declined = (detail: string): Tools.Outcome => ({
  result: Failure.declined(detail),
  failed: true,
});

/**
 * Registers the tools of `toolkit` on the page's WebMCP provider while the scope is
 * open, and unregisters each one when it closes.
 *
 * Each call runs its handler as a fiber that the call's abort signal interrupts. It
 * answers with the JSON value MCP returns, so a failure such as a precondition the
 * notebook no longer meets comes back as a value the agent reads and acts on. A call
 * outlives its tool's registration, as WebMCP specifies, and ends with the scope. The
 * agent then hears that the page went elsewhere and whether the call may have landed.
 * With `Calls` in context, each call is published there once its result is in.
 */
export const register = Effect.fnUntraced(function* <
  ToolSet extends Record<string, Tool.Any>,
  R = never,
>(toolkit: Toolkit.Toolkit<ToolSet>, options: Options<R> = {}) {
  const provider = yield* CurrentProvider;
  if (provider === undefined) {
    return;
  }
  const ready = yield* Deferred.make<void>();
  const waitForToolsUntil =
    provider.kind === "toolManager"
      ? provider.manager.waitForToolsUntil?.bind(provider.manager)
      : provider.context.waitForToolsUntil?.bind(provider.context);
  waitForToolsUntil?.(Effect.runPromise(Deferred.await(ready)));
  yield* Effect.addFinalizer(() => Deferred.succeed(ready, undefined));

  const scope = yield* Effect.scope;
  const handled = yield* toolkit;
  const published = yield* Effect.serviceOption(Calls);
  const run =
    yield* FiberSet.makeRuntimePromise<Tool.HandlerServices<ToolSet[keyof ToolSet]>>();
  // Set before the calls still running are interrupted, so each can say why it ended.
  let left = false;
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      left = true;
    }),
  );
  const ask =
    options.ask ?? ((): Effect.Effect<Answer> => Effect.succeed({ _tag: "Declined" }));

  const handle = (name: keyof ToolSet & string, params: Schema.JsonObject) =>
    Tools.settle(name, handled.handle(name, params, undefined, Tools.strict));

  const confirmed = Effect.fnUntraced(function* (
    name: keyof ToolSet & string,
    params: Schema.JsonObject,
  ) {
    const host = Option.getOrElse(decodeString(params.host), () => "");
    const notebook = Option.getOrElse(decodeString(params.notebook), () => "");
    if (name === Tools.NotebookDelete.name) {
      // The handler asks once it knows that the notebook is as the agent read it.
      return yield* handle(name, params).pipe(
        Effect.provideService(Tools.Approval, (target) =>
          Effect.map(
            ask({ _tag: "Delete", ...target }),
            (answer) => answer._tag !== "Declined",
          ),
        ),
      );
    }
    const cells = Option.getOrElse(decodeStrings(params.cells), () => []);
    if (
      name === Tools.NotebookRun.name &&
      cells.length > 0 &&
      options.ask !== undefined
    ) {
      const answer = yield* ask({ _tag: "Run", host, notebook, cells });
      if (answer._tag === "Declined") {
        return declined(`The person did not run ${cells.join(", ")}.`);
      }
    }
    const code = Option.getOrUndefined(decodeString(params.code));
    if (
      name === Tools.NotebookExecute.name &&
      code !== undefined &&
      options.ask !== undefined
    ) {
      const answer = yield* ask({ _tag: "Execute", host, notebook, code });
      if (answer._tag === "Declined") {
        return declined("The person did not run the code.");
      }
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
      : { result: answer.result, failed: isFailure(answer.result) };
  });

  /** Registers `name` in a scope of its own, which unregisters it when it closes. */
  const add = Effect.fnUntraced(function* (name: keyof ToolSet & string) {
    const tool: Tool.Any = toolkit.tools[name];
    const { schema, filled, withheld } = inputOf(tool, options.bound);
    const own = yield* Scope.fork(scope);
    const controller = new AbortController();
    yield* Scope.addFinalizer(
      own,
      Effect.sync(() => controller.abort()),
    );
    const title = titleOf(name, tool);
    const description = descriptionOf(name, tool);
    const annotations = annotationsOf(tool);
    const changes = !Context.get(tool.annotations, Tool.Readonly);
    const execute: Execute = (input, call) => {
      if (left) {
        return Promise.resolve(Failure.left(false));
      }
      const params: Schema.JsonObject =
        name === Tools.Catalog.name && asksGuide(input) && options.bound !== undefined
          ? guideHere(options.bound)
          : Object.fromEntries([
              ...Object.entries(input).filter(([field]) => !withheld.has(field)),
              ...Object.entries(filled),
            ]);
      return run(
        Effect.gen(function* () {
          const { result, failed } = yield* confirmed(name, params);
          if (Option.isSome(published)) {
            yield* PubSub.publish(published.value, {
              tool: name,
              host: Option.getOrNull(decodeString(params.host)),
              notebook: Option.getOrNull(decodeString(params.notebook)),
              action: namedIn(params).action?.kind ?? null,
              cells: touched(params, result),
              failed,
            });
          }
          return result;
        }),
        { signal: call?.signal },
      ).catch((error: unknown) => {
        if (left && call?.signal.aborted !== true) {
          return Failure.left(changes);
        }
        throw error;
      });
    };
    const refused = (error: unknown) => {
      if (!controller.signal.aborted) {
        void run(
          Effect.logWarning("mori.webmcp.tool_refused", Cause.fail(error)).pipe(
            Effect.annotateLogs({ tool: name }),
          ),
        );
      }
    };
    try {
      const promise =
        provider.kind === "toolManager"
          ? provider.manager.registerTool(
              {
                name,
                naturalLanguageProperties: {
                  title,
                  description,
                  inputSchema: schema,
                  outputSchema: defaultOutputSchema,
                  annotations,
                },
                execute,
              },
              { signal: controller.signal },
            )
          : provider.context.registerTool(
              {
                name,
                title,
                description,
                inputSchema: schema,
                outputSchema: defaultOutputSchema,
                annotations,
                execute,
              },
              { signal: controller.signal },
            );
      promise?.catch(refused);
    } catch (error) {
      refused(error);
    }
    return own;
  });

  const names: ReadonlyArray<keyof ToolSet & string> = Object.keys(
    toolkit.tools,
  ).filter((name) => options.only === undefined || options.only.includes(name));
  const registered = new Map<string, Scope.Closeable>();
  const reconcile = Effect.fnUntraced(function* (
    offered: ReadonlySet<string> | undefined,
  ) {
    for (const name of names) {
      const wanted = offered === undefined || Tools.offers(name, offered);
      const current = registered.get(name);
      if (wanted && current === undefined) {
        registered.set(name, yield* add(name));
      } else if (!wanted && current !== undefined) {
        registered.delete(name);
        yield* Scope.close(current, Exit.void);
      }
    }
    yield* Deferred.succeed(ready, undefined);
  });

  yield* (options.offered ?? Stream.succeed(undefined)).pipe(
    Stream.runForEach(reconcile),
    Effect.ensuring(Deferred.succeed(ready, undefined)),
    Effect.forkIn(scope),
  );
  yield* Deferred.await(ready);
});
