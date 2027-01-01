/** The value a whole number of positive steps above the origin. */
export declare const at: (origin: number, step: number, count: number) => number;
/** How many whole steps fit between two finite bounds. */
export declare function count(min: number, max: number, step: number): number;
/**
 * Whether a finite value is an integer number of positive steps from the origin.
 *
 * A grid such as `1 / 3` apart has points that no JSON number holds, so a point counts
 * as the number nearest to it.
 */
export declare function contains(value: number, origin: number, step: number): boolean;
/**
 * Move a finite value by a whole number of positive steps, stopping at the last reachable
 * value in bounds. With `min`, the grid starts there, and a value off it goes to the next
 * place on it first.
 */
export declare function advance(value: number, step: number, count: number, min?: number, max?: number): number;
