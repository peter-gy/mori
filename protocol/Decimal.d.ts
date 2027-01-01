/**
 * Reads decimal text exactly, as the protocol carries numbers that must not round,
 * such as binding steps and relation filter thresholds.
 *
 * @example
 * ```ts
 * import * as Decimal from "@mori/protocol/Decimal";
 *
 * Decimal.parse("-12.50"); // { coefficient: -1250n, exponent: -2n }
 * Decimal.parse("1e3"); // { coefficient: 1n, exponent: 3n }
 * ```
 *
 * @module
 */
/** The exact value `coefficient × 10^exponent`. */
export interface Decimal {
    readonly coefficient: bigint;
    readonly exponent: bigint;
}
/**
 * Parses decimal text with an optional sign, fraction, and exponent, such as `-12.5`,
 * `.5`, or `1e-3`, ignoring surrounding whitespace. Answers undefined for any other
 * text, including `Infinity` and `NaN`.
 */
export declare function parse(text: string): Decimal | undefined;
