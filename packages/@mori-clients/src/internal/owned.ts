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
export class Owned {
  #free = new WeakSet<object>();

  /** The map to write into in place of `map`. */
  own<T>(map: Map<string, T>): Map<string, T> {
    if (this.#free.has(map)) {
      return map;
    }
    const copy = new Map(map);
    this.#free.add(copy);

    return copy;
  }

  put<T extends { readonly id: string }>(
    map: Map<string, T>,
    record: T,
  ): Map<string, T> {
    return this.own(map).set(record.id, record);
  }

  drop<T>(map: Map<string, T>, id: string): Map<string, T> {
    return this.#dropAll(map, map.has(id) ? [id] : []);
  }

  dropWhere<T>(map: Map<string, T>, matches: (item: T) => boolean): Map<string, T> {
    return this.#dropAll(
      map,
      Array.from(map).flatMap(([id, item]) => (matches(item) ? [id] : [])),
    );
  }

  #dropAll<T>(map: Map<string, T>, ids: ReadonlyArray<string>): Map<string, T> {
    if (ids.length === 0) {
      return map;
    }
    const next = this.own(map);
    for (const id of ids) {
      next.delete(id);
    }

    return next;
  }

  /** The set to write into in place of `set`. */
  ownSet<T>(set: Set<T>): Set<T> {
    if (this.#free.has(set)) {
      return set;
    }
    const copy = new Set(set);
    this.#free.add(copy);

    return copy;
  }

  /** Leaves one map as it is from now on. */
  release<T>(map: Map<string, T>): void {
    this.#free.delete(map);
  }

  /** Leaves every map as it is from now on, as when somebody read the state. */
  releaseAll(): void {
    this.#free = new WeakSet();
  }
}
