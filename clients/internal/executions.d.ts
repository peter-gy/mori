/**
 * The executions of a notebook, in the order that tells which of a cell's is the latest.
 *
 * @module
 */
import type { Execution } from "../Freshness.js";
/**
 * Takes an execution as its host publishes it.
 *
 * It keeps its place, except that one which completes goes behind its cell's others. A
 * host may keep a cell's last result while the next execution runs, and publish that
 * result again when the cell's code updates a value, so after a resume the old one can
 * have arrived behind the new one.
 *
 * `executions` changes in place, so a caller passes a map that is its own.
 */
export declare const publish: <E extends Execution>(executions: Map<string, E>, execution: E) => Map<string, E>;
