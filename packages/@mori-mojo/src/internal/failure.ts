/**
 * Reads what a Mojo program says when it fails: an error that no cell caught, or the last
 * words of a program that ended.
 *
 * Mojo writes the place in the generated code before the message of a failed assertion or
 * of `abort`. The place becomes a line, and its path never reaches a reader.
 *
 * @module
 */

/** Why a cell failed. */
export interface Failure {
  readonly name: string;
  readonly message: string;
  /** The line of the generated unit that failed, counted from 1, when Mojo names it. */
  readonly line: number | null;
}

/** A place in a generated unit, or in the standard library, whose path has no root. */
const place =
  /^(?:ABORT:|At:?) (?:\/[^\n]*?\/(__mori_u_\w+)|Mojo\/stdlib\/std\/[^\n:]+)\.mojo:(\d+):\d+: /m;
const places = new RegExp(place.source, "gm");

/** Removes the places in generated code from what a program wrote. */
export const withoutPlaces = (text: string): string => text.replaceAll(places, "");

/** Splits the text at its last place. */
function locate(
  text: string,
): { readonly message: string; readonly line: number | null } | null {
  const last = [...text.matchAll(places)].at(-1);

  if (last === undefined) {
    return null;
  }
  const [whole, file, line] = last;

  return {
    message: text.slice(last.index + whole.length).trim(),
    line: file === undefined ? null : Number(line),
  };
}

/** The failure of a cell that raised `text`. */
export function raised(text: string): Failure {
  const { message, line } = locate(text) ?? { message: text, line: null };

  // The standard library raises this error without the key.
  if (/^DictKeyError\b/.test(message)) {
    return { name: "DictKeyError", message: "The dictionary has no such key", line };
  }
  const [, name, rest] = /^([A-Z]\w*Error): ([^]+)$/.exec(message) ?? [];

  return { name: name ?? "Error", message: rest ?? message, line };
}

/**
 * Why the program ended with `cause`, such as `SIGTRAP`, after it wrote `written`.
 * `lineOf` finds the line of the cell that a line of the generated unit came from.
 */
export function crashed(
  written: string,
  cause: string,
  lineOf: (line: number) => number | null = () => null,
): string {
  const lost = "so the values of all cells are gone";
  const known = locate(written);
  const reason = known?.message.replace(/^Assert Error: /, "") ?? "";

  if (known === null || reason === "") {
    const last = written.trimEnd().split("\n").at(-1) ?? "";

    return `The program ended with ${cause}, ${lost}${last === "" ? "" : `\nIt last wrote: ${last}`}`;
  }
  const line = known.line === null ? null : lineOf(known.line);

  return `${line === null ? "" : `Line ${line}: `}${reason}\nThe program ended, ${lost}`;
}
