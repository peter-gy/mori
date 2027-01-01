import { Effect } from "effect";
import type * as Notebook from "../Notebook.js";
import { Problems } from "../Protocol.js";
import type * as Engine from "./engine.js";
import type { Executions } from "./executions.js";
/** The reads a notebook offers. */
export type Reads = Pick<Notebook.Interface, "queryRelation" | "exportRelation" | "relation" | "readOutput" | "readValue">;
/** What the reads need of their notebook. */
export interface Options {
    readonly engine: Pick<Engine.Engine, "queryRelation" | "exportRelation" | "readValue">;
    readonly executions: Executions;
    /** Whether the notebook's runtime has not ended. */
    readonly live: () => boolean;
    /**
     * Runs a check under the notebook's lock, once every report the backend made is
     * applied. Fails with `NotFoundProblem` once the notebook is gone.
     */
    readonly settled: <A, E>(check: Effect.Effect<A, E>) => Effect.Effect<A, E | Problems.NotFoundProblem>;
}
/** Makes the reads of one notebook. */
export declare function make({ engine, executions, live, settled }: Options): Reads;
