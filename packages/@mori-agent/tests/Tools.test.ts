/** What every client of the tools is told about them, over each job a tool does. */
import { describe, expect, it } from "@effect/vitest";
import { Context, Effect, Schema } from "effect";
import { Tool } from "effect/ai";
import * as Tools from "../src/Tools.ts";

const Definition = Schema.Struct({
  properties: Schema.Record(Schema.String, Schema.Json),
  additionalProperties: Schema.optionalKey(Schema.Boolean),
  description: Schema.optionalKey(Schema.String),
});
const Input = Schema.Struct({
  type: Schema.Literal("object"),
  properties: Schema.Record(Schema.String, Schema.Json),
  additionalProperties: Schema.Literal(false),
  $defs: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
});
const Tagged = Schema.Struct({
  anyOf: Schema.NonEmptyArray(Schema.Struct({ $ref: Schema.String })),
});

/** The unions tagged on `kind`, with the tools that take them. */
const jobs = {
  catalog: Tools.Listing,
  notebook_read: Tools.View,
  data_query: Tools.Source,
  notebook_edit: Tools.Edit,
  notebook_interact: Tools.Interaction,
  runtime_control: Tools.Control,
  notebook_create: Tools.Origin,
  notebook_manage: Tools.Manage,
};

/** Each job by tool, with the operations it may ask for. */
const asked = [
  ...Object.entries(jobs).flatMap(([tool, { members }]) =>
    members.map((member) => ({
      tool,
      kind: member.fields.kind.literal,
      needs: new Set<string>(member.needs),
      operations: new Set<string>([...member.needs, ...member.uses]),
    })),
  ),
  ...[
    ["notebook_run", Tools.single.running] as const,
    ["notebook_execute", Tools.single.executing] as const,
    ["notebook_save", Tools.single.saving] as const,
    ["data_export", Tools.single.exporting] as const,
    ["notebook_delete", Tools.single.deleting] as const,
  ].map(([tool, { needs, uses }]) => ({
    tool,
    kind: "",
    needs: new Set<string>(needs),
    operations: new Set<string>([...needs, ...uses]),
  })),
];

const reads = new Set([
  "mori.sql.sources",
  "mori.files.formats",
  "mori.output.read",
  "mori.relation.query",
  "mori.sql.selection",
  "mori.value.read",
  "mori.sql.catalog",
  "mori.sql.catalog.query",
  "mori.sql.preview",
]);
/** These let notebook code go on, which can reach anything. */
const runs = new Set(["runtime.run", "runtime.execute", "input.reply"]);
/** These replace something, and the reply's `undo` puts it back. */
const undone = new Set([
  "notebook.edit",
  "notebook.update",
  "notebook.extensions.breakpoints.replace",
  "notebook.extensions.configuration.set",
  "mori.notebook.configure",
  "mori.binding.commit",
]);
/** These add something, or end what another run or start brings back. */
const harmless = new Set([
  "notebook.create",
  "notebook.open",
  "notebook.emit",
  "mori.sql.join",
  "mori.files.import",
  "runtime.start",
  "runtime.stop",
  "runtime.restart",
  "runtime.interrupt",
  "runtime.cancel",
]);
/** These replace or remove what neither the reply nor a rerun gives back. */
const losses = new Set(["notebook.save", "mori.relation.export", "notebook.delete"]);

const target = { host: "h", notebook: "n" };
const mismatch = (name: keyof typeof Tools.toolkit.tools, input: unknown) =>
  Effect.flip(
    Schema.decodeUnknownEffect(
      Schema.toCodecJson(Tools.toolkit.tools[name].parametersSchema),
      Tools.strict,
    )(input),
  ).pipe(Effect.map(({ message }) => message));

describe("a tool's input", () => {
  for (const [name, tool] of Object.entries(Tools.toolkit.tools)) {
    it(`${name} is one closed object whose jobs are closed, named, and described`, () => {
      const input = Schema.decodeUnknownSync(Input)(Tools.inputSchema(tool));
      for (const property of Object.values(input.properties)) {
        if (!Schema.is(Tagged)(property)) {
          continue;
        }
        for (const { $ref } of property.anyOf) {
          const kind = $ref.replace("#/$defs/", "");
          const definition = Schema.decodeUnknownSync(Definition)(input.$defs?.[kind]);
          expect(definition.properties.kind, kind).toMatchObject({ enum: [kind] });
          expect(definition.additionalProperties, kind).toBe(false);
          expect(definition.description, kind).toBeTruthy();
        }
      }
      expect(tool.description?.length ?? 0).toBeLessThan(150);
    });
  }

  it.effect("answers a combination it does not take with what it does", () =>
    Effect.gen(function* () {
      expect(
        yield* mismatch("notebook_interact", {
          ...target,
          action: { kind: "message", text: "hi", event: { type: "x.y" } },
        }),
      ).toContain("`message` takes kind, text, to");
      expect(
        yield* mismatch("data_query", {
          ...target,
          source: { kind: "relations", relations: [] },
        }),
      ).toMatch(/"table"[^]*"selection_sql"[^]*"variable"[^]*"schema"[^]*"relation"/);
      expect(
        yield* mismatch("data_query", { ...target, table: {}, preview_sql: "" }),
      ).toContain(
        "one `kind` of table, selection_sql, variable, schema, relation, draft",
      );
      expect(
        yield* mismatch("notebook_manage", { ...target, action: { kind: "rename" } }),
      ).toContain('["action"]["name"]');
      expect(
        yield* mismatch("notebook_render", {
          ...target,
          show: { kind: "canvas", cell: "a" },
        }),
      ).toContain("`canvas` takes only kind");
    }),
  );
});

describe("a tool's hints", () => {
  it("rest on what each operation of the contract does", () => {
    const sorted = [reads, runs, undone, harmless, losses].flatMap((ids) => [...ids]);
    expect(sorted.toSorted()).toEqual([...Tools.contract].toSorted());
  });

  for (const { tool: name, kind, operations } of asked) {
    it(`hold for ${name}${kind === "" ? "" : ` (${kind})`}`, () => {
      const tool = new Map(Object.entries(Tools.toolkit.tools)).get(name);
      const { annotations } = tool ?? { annotations: Context.empty() };
      if (Context.get(annotations, Tool.Readonly)) {
        expect([...operations].filter((id) => !reads.has(id))).toEqual([]);
      }
      if (!operations.isDisjointFrom(runs)) {
        expect(Context.get(annotations, Tool.OpenWorld)).toBe(true);
      }
      if (!operations.isDisjointFrom(losses)) {
        expect(Context.get(annotations, Tool.Destructive)).toBe(true);
      }
    });
  }
});

describe("the tools a client offers", () => {
  it("include one while any of its jobs is permitted", () => {
    for (const { tool, needs } of asked) {
      for (const id of needs) {
        expect(Tools.offers(tool, new Set([id])), `${tool} with ${id}`).toBe(true);
      }
    }
  });

  it("are the reading ones while nothing is permitted", () => {
    expect(
      Object.keys(Tools.toolkit.tools).filter((name) =>
        Tools.offers(name, new Set<string>()),
      ),
    ).toEqual(["catalog", "notebook_read", "notebook_render"]);
  });

  it("leave a page's own tools alone", () => {
    expect(Tools.offers("workspace_read", new Set<string>())).toBe(true);
  });
});
