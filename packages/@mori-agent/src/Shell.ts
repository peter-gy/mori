/**
 * Runs one agent tool from the shell: JSON in, JSON out.
 *
 * `mori agent` is this module. With no arguments it prints the instructions `mori mcp`
 * sends at connect, followed by every tool. `mori agent help <tool>` prints a tool's
 * parameters as JSON Schema, and `mori agent <tool> '<json>'` calls it and prints its
 * result. Separate calls share what the agent read through a private file, so an edit
 * in one call is checked against a read in an earlier one.
 *
 * @example
 * ```sh
 * mori agent notebook_read '{"host": "mori-sql", "notebook": "ecommerce_analytics.duckdb"}'
 * ```
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import { Effect, Layer, Schema, Stream } from "effect";
import { Tool } from "effect/ai";
import * as Hosts from "./Hosts.ts";
import * as Local from "./Local.ts";
import * as Mcp from "./Mcp.ts";
import * as Cache from "@mori/render/Cache";
import * as Renders from "./Renders.ts";
import * as Skill from "./Skill.ts";
import * as Handlers from "./Handlers.ts";
import * as Tools from "./Tools.ts";

/** What a call printed and whether it succeeded. */
export interface Outcome {
  readonly ok: boolean;
  readonly output: string;
}

/** How `mori agent` reaches hosts and where it keeps what it read. */
export interface Options extends Local.Options {
  /** The file that keeps the etags earlier calls read. */
  readonly reads: string;
  /** The built web app. Without it, notebook_render draws only images and SVG. */
  readonly web?: string | undefined;
}

type Name = keyof typeof Tools.toolkit.tools;

const isName = (name: string): name is Name => Object.hasOwn(Tools.toolkit.tools, name);

const names = Object.keys(Tools.toolkit.tools).filter(isName);

/** The tool `name` means, accepting the operation id's dots for underscores. */
const named = (name: string): Name | undefined =>
  names.find((candidate) => candidate === name.replaceAll(".", "_"));

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));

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
    "Run `mori agent <tool> '<json>'`. `mori agent help <tool>` prints a tool's parameters, and `mori agent skill <dir>` writes the mori-notebooks skill.",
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
  const path = NodePath.join(
    Cache.renders(),
    `${metadata.key}.${Cache.extension(metadata.mime_type)}`,
  );
  return Effect.promise(async () => {
    await NodeFs.mkdir(NodePath.dirname(path), { recursive: true });
    await NodeFs.writeFile(path, Buffer.from(data, "base64"));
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
        output: `${Mcp.instructions(found.hosts)}\n\n${usage(names)}\n`,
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
      const written = yield* Effect.promise(async () => {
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
        output: `Wrote the ${Skill.name} skill to ${target}, ${written} files.\n`,
      } satisfies Outcome;
    }
    if (first === "help") {
      const name = named(rest[0] ?? "");
      if (name === undefined) {
        return { ok: rest.length === 0, output: `${usage(names)}\n` } satisfies Outcome;
      }
      const tool = Tools.toolkit.tools[name];
      return {
        ok: true,
        output: `${name}\n\n${Tool.getDescription(tool) ?? ""}\n\nParameters\n${JSON.stringify(Tool.getJsonSchema(tool), null, 2)}\n`,
      } satisfies Outcome;
    }
    const name = named(first);
    if (name === undefined) {
      return {
        ok: false,
        output: `No tool named ${first}.\n\n${usage(names)}\n`,
      } satisfies Outcome;
    }
    let params: Schema.Json;
    try {
      params = decodeJson(rest.join(" ") || "{}");
    } catch (error) {
      return {
        ok: false,
        output: `The parameters must be one JSON object: ${String(error)}\n`,
      } satisfies Outcome;
    }
    const toolkit = yield* Tools.toolkit;
    const outcome = yield* toolkit.handle(name, params).pipe(
      Effect.flatMap(Stream.runLast),
      Effect.flatMap((last) =>
        last._tag === "None"
          ? Effect.succeed({ ok: false, output: "The tool returned nothing.\n" })
          : Effect.map(written(last.value.encodedResult), (result) => ({
              ok: !last.value.isFailure,
              output: `${JSON.stringify(result)}\n`,
            })),
      ),
      Effect.catch((error) =>
        Effect.succeed({
          ok: false,
          output: `${JSON.stringify(
            {
              problem: {
                type: "urn:mori:agent:invalid-parameters",
                title: "The parameters do not match the tool",
                detail: error.message,
              },
              next: `Run \`mori agent help ${name}\` for its parameters.`,
            },
            null,
            2,
          )}\n`,
        }),
      ),
    );
    return outcome satisfies Outcome;
  }).pipe(
    Effect.provide(
      Handlers.layer.pipe(
        Layer.provideMerge(Local.reads(options.reads)),
        Layer.provideMerge(Local.layer(options)),
        Layer.provideMerge(Layer.succeed(Local.Web, options.web)),
      ),
    ),
    Effect.scoped,
  );
