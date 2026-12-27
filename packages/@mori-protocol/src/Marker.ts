/**
 * How a cell of a composite document names its engine: `%%` and the engine's kind on the
 * first line, with the engine's code below it.
 *
 * ```text
 * %%sql
 * SELECT 1
 * ```
 *
 * Which engine a cell belongs to is the host's to say, as `engine` in `mori.syntax`. A
 * client writes a marker into a new cell, and otherwise treats the line as text.
 *
 * @module
 */

/** The first line of a cell that starts with a marker, or null for one without. */
export const line = (code: string): string | null =>
  code.startsWith("%%") ? (code.split("\n", 1)[0] ?? "") : null;

/** The code of a cell of the engine `kind` that holds `body`. */
export const write = (kind: string, body: string): string => `%%${kind}\n${body}`;
