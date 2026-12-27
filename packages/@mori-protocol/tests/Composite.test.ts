import * as NodeFs from "node:fs/promises";
import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { events } from "../src/Contract.ts";
import { Composite, Links, Segment } from "../src/extensions/composite.ts";

const fixture = (stream: "catalog" | "notebook") =>
  new URL(`../extensions/composite/fixtures/${stream}-events.sse`, import.meta.url);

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
  it("decodes the stream example of each stream", async () => {
    const decode = Schema.decodeUnknownSync(events.NotebookStreamEvent);
    const decoded = (await read(fixture("notebook"))).map((event) => decode(event));
    expect(decoded.map(({ event }) => event)).toEqual([
      "mori.links",
      "mori.segment",
      "mori.segment.removed",
    ]);
    const catalog = Schema.decodeUnknownSync(events.CatalogStreamEvent);
    expect(
      (await read(fixture("catalog"))).map((event) => catalog(event).event),
    ).toEqual(["mori.composite", "mori.composite.removed"]);
  });

  it("describes every property and names every object", () => {
    const lacking = [Composite, Links, Segment].flatMap((schema) => {
      const { definitions } = Schema.toJsonSchemaDocument(schema);

      return Object.entries(definitions).flatMap(([name, definition]) =>
        name.startsWith("Mori")
          ? Object.entries(definition.properties ?? {}).flatMap(([key, property]) =>
              JSON.stringify(property).includes('"description"')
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

  it("carries engines on the catalog stream alone, and links on the notebook stream alone", async () => {
    const catalog = Schema.decodeUnknownResult(events.CatalogStreamEvent);
    const notebook = Schema.decodeUnknownResult(events.NotebookStreamEvent);
    const [composite] = await read(fixture("catalog"));
    const [links] = await read(fixture("notebook"));

    expect([catalog(composite)._tag, notebook(composite)._tag]).toEqual([
      "Success",
      "Failure",
    ]);
    expect([catalog(links)._tag, notebook(links)._tag]).toEqual(["Failure", "Success"]);
  });
});
