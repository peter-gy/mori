/** Read self-contained table media without asking the host to execute code or fetch a file. @module */
import * as Bundle from "@mori/protocol/Bundle";
import * as Relations from "@mori/protocol/Relations";
import { Predicate, Schema } from "effect";
import * as Query from "./Query.ts";
import * as Rows from "./Rows.ts";

type Media = { readonly mimetype: string; readonly data: string };

interface Inline extends Relations.Descriptor {
  readonly query: (request: Relations.Query) => Relations.Result;
}

const resourceType = "application/vnd.dataresource+json";
const jsonType = "application/json";
const bundleType = Bundle.mimetype;
const maxInlineBytes = 8 * 1024 * 1024;
const encoder = new TextEncoder();
const decoded = new WeakMap<Media, Inline | null>();
let last: { media: Media; inline: Inline | null } | undefined;

const Resource = Schema.Struct({
  schema: Schema.Struct({
    fields: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        type: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
  data: Schema.Array(Schema.Unknown),
});
const isResource = Schema.is(Resource);

// marimo's JSON output spells the scalars it keeps typed as strings, such as
// "text/plain+float:2.5", and its frontend reads them back as values.
const marimoScalar = /^text\/plain\+(float|int|bool|none|str):(.*)$/s;

function scalar(text: string): string | boolean | null | Rows.NumberText {
  const match = marimoScalar.exec(text);
  if (!match) {
    return text;
  }
  const [, kind, value] = match;
  switch (kind) {
    case "str":
      return value;
    case "none":
      return null;
    case "bool":
      return value === "True";
    default:
      return Number.isFinite(Number(value)) ? new Rows.NumberText(value) : value;
  }
}

function parse(data: string, decode: (value: unknown) => Rows.Snapshot | null) {
  const value: unknown = JSON.parse(data, (_key: string, value: unknown, context) => {
    if (typeof value === "string") {
      return scalar(value);
    }
    if (typeof value !== "number") {
      return value;
    }
    if (!context?.source) {
      throw new TypeError("The browser cannot preserve JSON number precision");
    }
    return new Rows.NumberText(context.source);
  });
  return decode(value);
}

function records(value: unknown) {
  return Array.isArray(value) &&
    value.length <= Rows.maxRows &&
    Rows.isRecordArray(value)
    ? Rows.fromRecords(value)
    : null;
}

function resource(value: unknown) {
  if (
    !Predicate.isObject(value) ||
    !Array.isArray(value.data) ||
    value.data.length > Rows.maxRows ||
    !isResource(value) ||
    value.schema.fields.length === 0
  ) {
    return null;
  }
  const fields = value.schema.fields.map(({ name, type }) => ({
    name,
    type: type ?? "string",
  }));
  const rows = value.data;
  return Rows.fromCells(fields, rows.length, (row, column) => {
    const entry: unknown = rows[row];
    if (Array.isArray(entry) && entry.length === fields.length) {
      const values: ReadonlyArray<unknown> = entry;
      return values[column];
    }
    if (Predicate.isObject(entry)) {
      const name = fields[column].name;
      return Object.hasOwn(entry, name) ? entry[name] : null;
    }
    throw new TypeError("Expected one value per field in each data resource row");
  });
}

function delimited(data: string, separator: string): Rows.Snapshot | null {
  const text = data.replace(/^\uFEFF/, "");
  if (!text.length) {
    return null;
  }
  const rows: Array<Array<string | null>> = [];
  let row: Array<string | null> = [];
  let start = 0;
  while (start < text.length) {
    let end = start;
    let value: string | null;
    if (text[start] === '"') {
      end++;
      while (end < text.length) {
        end = text.indexOf('"', end);
        if (end < 0) {
          return null;
        }
        if (text[end + 1] !== '"') {
          break;
        }
        end += 2;
      }
      if (end === text.length) {
        return null;
      }
      value = text.slice(start + 1, end).replaceAll('""', '"');
      end++;
    } else {
      while (
        end < text.length &&
        text[end] !== separator &&
        !/["\r\n]/.test(text[end])
      ) {
        end++;
      }
      value = end === start ? null : text.slice(start, end);
    }
    row.push(value);
    if (row.length > Rows.maxColumns) {
      return null;
    }
    const delimiter = text[end];
    if (delimiter === separator) {
      start = end + 1;
      if (start === text.length) {
        rows.push([...row, null]);
      }
      continue;
    }
    if (delimiter !== undefined && delimiter !== "\n" && delimiter !== "\r") {
      return null;
    }
    rows.push(row);
    if (rows.length > Rows.maxRows + 1) {
      return null;
    }
    row = [];
    start = end + (delimiter === "\r" && text[end + 1] === "\n" ? 2 : 1);
  }
  const [header, ...dataRows] = rows;
  if (!header?.length || dataRows.some((item) => item.length !== header.length)) {
    return null;
  }
  const columns = header.map((name, column) => {
    const values = dataRows.flatMap((item) => item[column] ?? []);
    const type =
      values.length === 0
        ? "string"
        : values.every((value) => /^[+-]?(?:0|[1-9]\d*)$/.test(value))
          ? "integer"
          : values.every((value) =>
                /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value),
              )
            ? "number"
            : values.every((value) => /^(true|false)$/i.test(value))
              ? "boolean"
              : "string";
    return { name: name ?? "", type };
  });
  return Rows.fromCells(columns, dataRows.length, (r, c) => dataRows[r][c]);
}

function tableFrom(type: string, data: string): Rows.Snapshot | null {
  switch (type) {
    case jsonType:
      return parse(data, (value) => resource(value) ?? records(value));
    case resourceType:
      return parse(data, resource);
    case bundleType:
      return parse(data, (bundle) => {
        if (!Predicate.isObject(bundle)) {
          return null;
        }
        const typed = bundle[resourceType];
        const json = bundle[jsonType];
        return (
          (typeof typed === "string" ? parse(typed, resource) : resource(typed)) ??
          (typeof json === "string" ? parse(json, records) : records(json))
        );
      });
    case "text/csv":
      return delimited(data, ",");
    case "text/tab-separated-values":
      return delimited(data, "\t");
    default:
      return null;
  }
}

function revision(type: string, data: string) {
  let first = 2_166_136_261;
  let second = 0x9e_37_79_b9;
  for (let i = 0; i < data.length; i++) {
    const code = data.charCodeAt(i);
    first = Math.imul(first ^ code, 16_777_619);
    second = Math.imul(second ^ code, 2_246_822_519);
  }
  return `${type}:${data.length}:${(first >>> 0).toString(36)}${(second >>> 0).toString(36)}`;
}

/** Decode inline records, typed data resources, CSV, or TSV. HTML has no table decoder. */
export function decode(media: Media): Inline | null {
  const cached = decoded.get(media);
  if (cached !== undefined) {
    return cached;
  }
  if (last?.media.mimetype === media.mimetype && last.media.data === media.data) {
    return last.inline;
  }

  const type = media.mimetype.split(";", 1)[0].trim().toLowerCase();
  if (type === "text/html") {
    return null;
  }
  let inline: Inline | null = null;
  try {
    if (
      media.data.length <= maxInlineBytes &&
      encoder.encode(media.data).length <= maxInlineBytes
    ) {
      const table = tableFrom(type, media.data);
      if (table?.columns.length) {
        inline = {
          revision: Relations.Revision.make(revision(type, media.data)),
          columns: table.columns,
          rows: table.data.length,
          query: (request) => Query.query(table, request),
        };
      }
    }
  } catch {
    // The ordinary media renderer still receives the original data.
  }
  decoded.set(media, inline);
  if (inline !== null) {
    last = { media, inline };
  }
  return inline;
}
