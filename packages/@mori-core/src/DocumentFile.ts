/**
 * A document's cells and app config as text, under a signature line naming the format.
 *
 * The encoding keeps every cell's exact code with its id, name, and config, so a
 * document reads back with the etags it was written with. The first line is the
 * signature, the second holds the app config as JSON, and each cell is a header line
 * followed by its code. A header gives the code's length in UTF-16 code units, so code
 * may hold anything, including empty code and lines that look like headers.
 *
 * @example
 * ```ts
 * import * as DocumentFile from "@mori/core/DocumentFile";
 *
 * const signature = "# mori-sql notebook v1";
 * const text = DocumentFile.encode(signature, { cells: [{ id: cellId, code: "select 1" }] });
 * DocumentFile.isSigned(signature, text); // true
 * DocumentFile.decode(signature, text).cells; // [{ id: cellId, code: "select 1" }]
 * ```
 *
 * @module
 */
import { Schema } from "effect";
import * as Protocol from "./Protocol.ts";

/** The cells and app config a document file holds. */
export interface Content {
  readonly cells: ReadonlyArray<Protocol.CellInput>;
  readonly appConfig: Readonly<Record<string, Protocol.Json>>;
}

const AppConfig = Schema.Record(Schema.String, Schema.Json);

const CellHeader = Schema.Struct({
  id: Protocol.Schemas.CellId,
  name: Schema.optionalKey(Schema.String),
  config: Protocol.Schemas.CellInput.fields.config,
  length: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

const decodeAppConfig = Schema.decodeUnknownSync(AppConfig);
const decodeHeader = Schema.decodeUnknownSync(CellHeader);

/** Whether `text` starts with the signature line of a format. */
export const isSigned = (signature: string, text: string): boolean =>
  text.startsWith(signature + "\n");

/** Writes `content` in the format whose first line is `signature`. */
export function encode(
  signature: string,
  content: {
    readonly cells: Iterable<Protocol.CellInput>;
    readonly appConfig?: Readonly<Record<string, Protocol.Json>> | undefined;
  },
): string {
  const chunks = [signature, "\n# ", JSON.stringify(content.appConfig ?? {}), "\n"];

  for (const { id, name, config, code } of content.cells) {
    chunks.push(
      "# %% ",
      JSON.stringify({ id, name, config, length: code.length }),
      "\n",
      code,
      "\n",
    );
  }

  return chunks.join("");
}

/**
 * Reads a document written with `signature`.
 *
 * Throws when the text has another signature, a malformed header, or a cell whose code
 * ends before its length.
 */
export function decode(signature: string, text: string): Content {
  if (!isSigned(signature, text)) {
    throw new Error(`The document does not start with ${signature}`);
  }

  let position = signature.length + 1;

  const header = (prefix: string) => {
    const end = text.indexOf("\n", position);

    if (!text.startsWith(prefix, position) || end < 0) {
      throw new Error(`Invalid document header at offset ${position}`);
    }

    const value = text.slice(position + prefix.length, end);
    position = end + 1;

    return value;
  };

  const appConfig = decodeAppConfig(JSON.parse(header("# ")));
  const cells: Array<Protocol.CellInput> = [];

  while (position < text.length) {
    const { length, ...metadata } = decodeHeader(JSON.parse(header("# %% ")));
    const end = position + length;

    if (text[end] !== "\n") {
      throw new Error(`Cell ${metadata.id} ends before its length`);
    }

    cells.push({ ...metadata, code: text.slice(position, end) });
    position = end + 1;
  }

  return { cells, appConfig };
}
