/**
 * Describes what a Malloy cell defines: the bindings it reports and the schema it
 * shows when it runs no query.
 *
 * @module
 */
import * as Malloy from "@malloydata/malloy";
import type * as Protocol from "@mori/core/Protocol";
import type * as Analysis from "../Analysis.ts";

/** A name a cell binds, as the notebook's variables list it. */
export interface Binding {
  readonly name: string;
  readonly type: "source" | "query" | "given" | "type";
  readonly preview: string;
}

const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** The source `name` defines in `model`, or undefined for another kind of object. */
function explore(model: Malloy.Model, name: string): Malloy.Explore | undefined {
  const content = model.getContent(name);

  if (
    content === undefined ||
    content.type === "query" ||
    content.type === "userType"
  ) {
    return undefined;
  }
  try {
    return model.getExploreByName(name);
  } catch {
    return undefined;
  }
}

/** A field's kind and type as the schema table lists them. */
interface Row {
  readonly kind: string;
  readonly type: string;
}

function row(field: Malloy.Field): Row {
  if (field.isExploreField()) {
    const struct = field.structDef;

    if (struct.type === "record" || struct.type === "array") {
      return { kind: struct.type, type: "" };
    }
    return { kind: "join", type: Malloy.isJoined(struct) ? "join " + struct.join : "" };
  }
  if (field.isQueryField()) {
    return { kind: "view", type: "" };
  }
  return {
    kind: field.isCalculation() ? "measure" : "dimension",
    type: String(field.type),
  };
}

/** How many fields of each kind a source has, such as `4 dimensions · 2 measures`. */
function counts(source: Malloy.Explore): string {
  const tally = new Map<string, number>();

  for (const field of source.allFields) {
    const kind = row(field).kind;
    tally.set(kind, (tally.get(kind) ?? 0) + 1);
  }

  return (["dimension", "measure", "view", "join", "record", "array"] as const)
    .flatMap((kind) => {
      const count = tally.get(kind) ?? 0;
      return count === 0 ? [] : [count + " " + kind + (count === 1 ? "" : "s")];
    })
    .join(" · ");
}

/** The bindings a cell's definitions make, read from the model the cell built. */
export function bindings(model: Malloy.Model, parsed: Analysis.Cell): Array<Binding> {
  return parsed.defs.flatMap((name): Array<Binding> => {
    const given = parsed.givens.find((candidate) => candidate.name === name);

    if (
      given !== undefined ||
      (model.givens.has(name) && model.getContent(name) === undefined)
    ) {
      const value = given?.literal?.value.value;

      return [
        {
          name,
          type: "given",
          preview:
            value === undefined ? (given?.type ?? "given") : JSON.stringify(value),
        },
      ];
    }
    const content = model.getContent(name);

    if (content?.type === "query") {
      return [{ name, type: "query", preview: "query" }];
    }
    if (content?.type === "userType") {
      return [{ name, type: "type", preview: "type" }];
    }
    const source = explore(model, name);

    return source === undefined
      ? []
      : [{ name, type: "source", preview: counts(source) }];
  });
}

const cell =
  'style="text-align:left;vertical-align:top;padding:.25em .65em;border-bottom:1px solid #8885"';

/**
 * The schema a cell shows when it runs no query: each source it defines with its
 * dimensions, measures, views, and joins, and each given with its type and default.
 */
export function describe(
  model: Malloy.Model,
  parsed: Analysis.Cell,
): Protocol.Media | null {
  const parts: Array<string> = [];

  for (const name of parsed.defs) {
    const source = explore(model, name);

    if (source === undefined) {
      continue;
    }
    const rows = source.allFields.map((field) => ({ name: field.name, ...row(field) }));
    const order = ["dimension", "measure", "view", "join", "record", "array"];

    rows.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
    parts.push(
      '<h3 style="margin:.4em 0 .2em">' +
        escape(name) +
        ' <small style="font-weight:normal;opacity:.7">source · ' +
        escape(counts(source)) +
        "</small></h3>",
      '<div style="overflow:auto"><table style="border-collapse:collapse"><thead><tr>' +
        ["Field", "Kind", "Type"]
          .map((h) => "<th " + cell + ' scope="col">' + h + "</th>")
          .join("") +
        "</tr></thead><tbody>" +
        rows
          .map(
            (field) =>
              "<tr><td " +
              cell +
              "><code>" +
              escape(field.name) +
              "</code></td><td " +
              cell +
              ">" +
              field.kind +
              "</td><td " +
              cell +
              ">" +
              escape(field.type) +
              "</td></tr>",
          )
          .join("") +
        "</tbody></table></div>",
    );
  }

  const givens = parsed.givens.map(
    (given) =>
      "<li><code>$" +
      escape(given.name) +
      "</code> " +
      escape(given.type) +
      (given.literal === null
        ? ""
        : " = <code>" + escape(JSON.stringify(given.literal.value.value)) + "</code>") +
      "</li>",
  );

  if (givens.length > 0) {
    parts.push(
      '<ul style="margin:.2em 0;padding-left:1.2em">' + givens.join("") + "</ul>",
    );
  }

  const queries = parsed.defs.filter(
    (name) => model.getContent(name)?.type === "query",
  );

  if (queries.length > 0) {
    parts.push(
      "<p>Defines " +
        queries.map((name) => "<code>" + escape(name) + "</code>").join(", ") +
        "</p>",
    );
  }

  return parts.length === 0 ? null : { mimetype: "text/html", data: parts.join("\n") };
}
