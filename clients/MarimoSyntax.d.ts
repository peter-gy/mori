/**
 * Reads marimo's Python cells as `mori.syntax` describes them, for hosts that publish no
 * syntax of their own, such as stock marimo.
 *
 * The marimo convention has two shapes. A cell whose every statement assigns a literal
 * to a name, such as `growth = 0.08`, is a parameter cell, and each literal is a
 * parameter. Comment lines and blank lines may separate the assignments. A cell that
 * calls `mo.sql` on a string literal, optionally assigning the result and after comment
 * lines, embeds the SQL inside that literal. Generated Python cells import marimo
 * under a private name so they can run independently.
 *
 * @example
 * ```ts
 * import * as MarimoSyntax from "@mori/clients/MarimoSyntax";
 *
 * const { parameters } = MarimoSyntax.describe("growth = 0.08");
 * // [{ name: "growth", literal: { kind: "number", value: 0.08, integer: false }, ... }]
 * ```
 *
 * @module
 */
import * as Syntax from "../protocol/extensions/syntax.js";
/** The language every marimo cell is written in. */
export declare const language = "python";
/** Describes one marimo cell by the marimo convention, which names no engine. */
export declare function describe(code: string): Omit<Syntax.Description, "engine">;
/** Shows the table in the document and prints its values for the terminal. */
export declare function sql(query: string): string;
/** SQL documents read the Markdown call directly. Python needs its own import. */
export declare function markdown(text: string, target?: "python" | "sql"): string;
/** Whether text a person typed reads as SQL rather than Python, by its leading keyword. */
export declare function looksLikeSql(text: string): boolean;
