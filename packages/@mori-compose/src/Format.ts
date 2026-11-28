/**
 * The composite document file: `@mori/core`'s `DocumentFile` under its own signature.
 *
 * A file is a composite document when its first line is {@link signature}, whatever its
 * extension, so a document created at `conformance-1f2e.py` is found again after a
 * restart.
 *
 * ```text
 * # mori-compose notebook v1
 * # {}
 * # %% {"id":"threshold","name":"threshold","config":{…},"length":21}
 * %%sql
 * threshold = 500
 * ```
 *
 * @module
 */
import * as DocumentFile from "@mori/core/DocumentFile";
import type * as Protocol from "@mori/core/Protocol";

/** The first line of every composite document file. */
export const signature = "# mori-compose notebook v1";

/** Writes a composite document. */
export const encode = (content: {
  readonly cells: Iterable<Protocol.CellInput>;
  readonly appConfig?: Readonly<Record<string, Protocol.Json>> | undefined;
}): string => DocumentFile.encode(signature, content);

/** Reads a composite document. Throws for text in another format or a broken header. */
export const decode = (text: string): DocumentFile.Content =>
  DocumentFile.decode(signature, text);

/** Whether text, such as a file's first bytes, starts like a composite document. */
export const isDocument = (text: string): boolean =>
  DocumentFile.isSigned(signature, text);
