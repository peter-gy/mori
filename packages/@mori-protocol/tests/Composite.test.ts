import * as NodeFs from "node:fs/promises";
import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { events } from "../src/Contract.ts";
import { Composite, Links, Segment } from "../src/extensions/composite.ts";

const fixture = new URL(
  "../extensions/composite/fixtures/notebook-events.sse",
  import.meta.url,
);

/** The events of a server-sent event stream with one `data` line each. */
async function read(url: URL) {
  const text = await NodeFs.readFile(url, "utf8");
  return text
    .trim()
    .split("\n\n")
    .map((block) => {
      const event = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.+)$/m.exec(block)?.[1];
      return { event, data: JSON.parse(data ?? "null") as unknown };
    });
}

/** Whether a property's schema writes an object out in place of naming it. */
const inline = (property: unknown) => JSON.stringify(property).includes('"properties"');

describe("the composite feature", () => {
  it("decodes the stream example on the notebook stream", async () => {
    const decode = Schema.decodeUnknownSync(events.NotebookStreamEvent);
    const decoded = (await read(fixture)).map((event) => decode(event));
    expect(decoded.map(({ event }) => event)).toEqual([
      "mori.composite",
      "mori.links",
      "mori.segment",
      "mori.segment.removed",
    ]);
  });

  it("gives a segment's state the fields its status has", () => {
    const decode = Schema.decodeUnknownResult(Segment);
    const segment = (state: unknown) =>
      decode({
        id: "s1",
        run_id: "r1",
        engine: "sql",
        execution_ids: ["e1"],
        state,
        inputs: [],
      })._tag;
    const at = "2026-11-28T10:00:01.000Z";
    const outcome = { kind: "cancelled" };

    expect(segment({ status: "queued" })).toBe("Success");
    expect(segment({ status: "running", started_at: at })).toBe("Success");
    expect(segment({ status: "running" })).toBe("Failure");
    expect(
      segment({ status: "completed", started_at: null, completed_at: at, outcome }),
    ).toBe("Success");
    expect(segment({ status: "completed", started_at: at, completed_at: at })).toBe(
      "Failure",
    );
  });

  it("describes every property and names every object", () => {
    const lacking = [Composite, Links, Segment].flatMap((schema) => {
      const { definitions } = Schema.toJsonSchemaDocument(schema);

      return Object.entries(definitions).flatMap(([name, definition]) =>
        name.startsWith("Mori")
          ? Object.entries(definition.properties ?? {}).flatMap(([key, property]) =>
              key === "status" && name.startsWith("MoriSegment")
                ? []
                : JSON.stringify(property).includes('"description"')
                  ? inline(property)
                    ? [`${name}.${key} holds an object without a name`]
                    : []
                  : [`${name}.${key}`],
            )
          : [],
      );
    });

    expect(lacking).toEqual([]);
  });

  it("carries engines on the catalog stream and links on notebook streams alone", async () => {
    const decode = Schema.decodeUnknownResult(events.CatalogStreamEvent);
    const [composite, links] = await read(fixture);
    expect(decode(composite)._tag).toBe("Success");
    expect(decode(links)._tag).toBe("Failure");
  });
});
