/**
 * Writes the records of an event stream into states that readers can keep.
 *
 * @module
 */
/**
 * The maps a stream's reader may still write into, since nobody holds a state that shows
 * them.
 *
 * A state stays as it is once somebody read it, so the first record after that copies the
 * map it changes, and later ones write into the copy. A burst of records, or a snapshot,
 * thus copies a map once for each time somebody looks, whatever its size.
 */
export declare class Owned {
    #private;
    /** The map to write into in place of `map`. */
    own<T>(map: Map<string, T>): Map<string, T>;
    put<T extends {
        readonly id: string;
    }>(map: Map<string, T>, record: T): Map<string, T>;
    drop<T>(map: Map<string, T>, id: string): Map<string, T>;
    dropWhere<T>(map: Map<string, T>, matches: (item: T) => boolean): Map<string, T>;
    /** The set to write into in place of `set`. */
    ownSet<T>(set: Set<T>): Set<T>;
    /** Leaves one map as it is from now on. */
    release<T>(map: Map<string, T>): void;
    /** Leaves every map as it is from now on, as when somebody read the state. */
    releaseAll(): void;
}
