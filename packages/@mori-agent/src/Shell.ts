/**
 * Runs one agent tool from the shell: JSON in, JSON out.
 *
 * `mori agent` is this module. With no arguments it prints the instructions `mori mcp`
 * sends at connect, followed by every tool. `mori agent help <tool>` prints a tool's
 * parameters as JSON Schema, and `mori agent <tool> '<json>'` calls it and prints its
 * result. Calls with the same `--name` share what the agent read through a private file,
 * so an edit in one call is checked against a read in an earlier one. A call without a
 * name records nothing and may not replace anything.
 *
 * @example
 * ```sh
 * mori agent --name rates-k3xq notebook_read '{"host": "mori-sql", "notebook": "ecommerce_analytics.duckdb"}'
 * ```
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as Cache from "@mori/render/Cache";
import { Effect, Layer, Result, Schema } from "effect";
import { Tool } from "effect/ai";
import * as Handlers from "./Handlers.ts";
import * as Hosts from "./Hosts.ts";
import * as Local from "./Local.ts";
import * as Mcp from "./Mcp.ts";
import * as Reads from "./Reads.ts";
import * as Renders from "./Renders.ts";
import * as Skill from "./Skill.ts";
import * as Tools from "./Tools.ts";

/** What a call printed and whether it succeeded. */
export interface Outcome {
  readonly ok: boolean;
  readonly output: string;
}

/** How `mori agent` reaches hosts and where it keeps what it read. */
export interface Options extends Local.Options {
  /**
   * The file that keeps what this agent's earlier calls read. Without it the call records
   * nothing, because nobody can tell whose read it was.
   */
  readonly reads: string | undefined;
  /** The built web app. Without it, notebook_render draws only images and SVG. */
  readonly web?: string | undefined;
}

type Name = keyof typeof Tools.toolkit.tools;

const isName = (name: string): name is Name => Object.hasOwn(Tools.toolkit.tools, name);

const names = Object.keys(Tools.toolkit.tools).filter(isName);

const decodeJson = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.Json));

const firstSentence = (text: string | undefined) =>
  (text ?? "").split(/(?<=\.)\s/)[0] ?? "";

const usage = (tools: ReadonlyArray<Name>) => {
  const width = Math.max(20, ...tools.map((name) => name.length + 2));
  return [
    "Tools",
    ...tools.map(
      (name) =>
        `  ${name.padEnd(width)}${firstSentence(Tool.getDescription(Tools.toolkit.tools[name]))}`,
    ),
    "",
    "Run `mori agent --name <name> <tool> '<json>'`. Choose a name no other agent uses, such as `<task>-<4 random letters>`, and pass it on every call: an edit replaces only what an earlier call under that name read.",
    "`mori agent help <tool>` prints a tool's parameters, and `mori agent skill <dir>` writes the mori-notebooks skill.",
  ].join("\n");
};

/**
 * A result with its rendered bytes written to mori's render cache and replaced by the
 * file's `path`, which a harness opens as an image. Other results pass unchanged.
 */
const written = (result: unknown) => {
  const rendered = Renders.decodeResult(result);
  if (rendered === undefined) {
    return Effect.succeed(result);
  }
  const { data, ...metadata } = rendered;
  // A partial picture gets a name of its own, so it never stands in for a kept one.
  const path = NodePath.join(
    Cache.renders(),
    `${metadata.key}${metadata.partial ? ".partial" : ""}.${Cache.extension(metadata.mime_type)}`,
  );
  return Effect.promise(async () => {
    await Cache.replace(path, Buffer.from(data, "base64"));
    return { ...metadata, path };
  });
};

/** Runs one command of `mori agent`. */
export const run = (options: Options, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const [first, ...rest] = args;
    if (first === undefined) {
      const hosts = yield* Hosts.Service;
      const found = yield* hosts.hosts;
      return {
        ok: true,
        output: `${Mcp.instructions(found)}\n\n${usage(names)}\n`,
      } satisfies Outcome;
    }
    if (first === "skill") {
      const directory = rest[0];
      if (directory === undefined) {
        return {
          ok: false,
          output: "Usage: mori agent skill <directory>\n",
        } satisfies Outcome;
      }
      const hosts = yield* Hosts.Service;
      const found = yield* hosts.hosts;
      const target = NodePath.resolve(directory, Skill.name);
      const count = yield* Effect.promise(async () => {
        const files = Skill.files(found.hosts);
        for (const [path, text] of Object.entries(files)) {
          const file = NodePath.join(target, path);
          await NodeFs.mkdir(NodePath.dirname(file), { recursive: true });
          await NodeFs.writeFile(file, text);
        }
        return Object.keys(files).length;
      });
      return {
        ok: true,
        output: `Wrote the ${Skill.name} skill to ${target}, ${count} files.\n`,
      } satisfies Outcome;
    }
    if (first === "help") {
      const requested = rest[0] ?? "";
      if (!isName(requested)) {
        return { ok: rest.length === 0, output: `${usage(names)}\n` } satisfies Outcome;
      }
      const tool = Tools.toolkit.tools[requested];
      return {
        ok: true,
        output: `${requested}\n\n${Tool.getDescription(tool) ?? ""}\n\nParameters\n${JSON.stringify(Tools.inputSchema(tool), null, 2)}\n`,
      } satisfies Outcome;
    }
    if (!isName(first)) {
      return {
        ok: false,
        output: `No tool named ${first}.\n\n${usage(names)}\n`,
      } satisfies Outcome;
    }
    const decoded = decodeJson(rest.join(" ") || "{}");
    if (Result.isFailure(decoded)) {
      return {
        ok: false,
        output: `The parameters must be one JSON object: ${decoded.failure.message}\n`,
      } satisfies Outcome;
    }
    const toolkit = yield* Tools.toolkit;
    const { result, failed } = yield* Tools.settle(
      first,
      toolkit.handle(first, decoded.success, undefined, Tools.strict),
    );
    return {
      ok: !failed,
      output: `${JSON.stringify(failed ? result : yield* written(result))}\n`,
    } satisfies Outcome;
  }).pipe(
    Effect.provide(
      Handlers.layer.pipe(
        Layer.provideMerge(
          options.reads === undefined ? Reads.unnamed : Local.reads(options.reads),
        ),
        Layer.provideMerge(Local.layer(options)),
        Layer.provideMerge(Layer.succeed(Local.Web, options.web)),
      ),
    ),
    Effect.scoped,
  );
