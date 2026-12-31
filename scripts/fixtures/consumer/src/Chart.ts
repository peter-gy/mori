/**
 * The cells of a chart document, which the host and its clients name alike.
 *
 * @module
 */

/** The cells by what they hold: the rows, and how to draw them. */
export const cells = { query: "query", chart: "chart" } as const;

/** One of the document's cells. */
export type Cell = keyof typeof cells;
