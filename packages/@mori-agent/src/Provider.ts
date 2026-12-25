/**
 * What a browser offers for registering [WebMCP](https://webmachinelearning.github.io/webmcp/)
 * tools.
 *
 * {@link Current} finds the W3C `window.toolManager` (`ToolManagerTool` with
 * `naturalLanguageProperties`), or the flat registrations of current Chromium and
 * `@w3c/webmcp-polyfill` on `document.modelContext` and `navigator.modelContext`. It
 * loads without the agent toolkit, so a page asks it first and loads the toolkit only in
 * a browser that has an agent.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import * as Provider from "@mori/agent/Provider";
 *
 * const hasAgent = Effect.map(Provider.Current, (provider) => provider !== undefined);
 * ```
 *
 * @module
 */
import { Context, Predicate } from "effect";
import type { JsonSchema, Schema } from "effect";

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

/** As much of `document.modelContext` / `navigator.modelContext` as `WebMcp.register` uses. */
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

/** As much of W3C `window.toolManager` as `WebMcp.register` uses. */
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
export const Current = Context.Reference<Provider | undefined>("@mori/agent/Provider", {
  defaultValue: detectProvider,
});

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
