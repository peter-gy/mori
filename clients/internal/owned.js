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
    #free = new WeakSet();
    /** The map to write into in place of `map`. */
    own(map) {
        if (this.#free.has(map)) {
            return map;
        }
        const copy = new Map(map);
        this.#free.add(copy);
        return copy;
    }
    put(map, record) {
        return this.own(map).set(record.id, record);
    }
    drop(map, id) {
        return this.#dropAll(map, map.has(id) ? [id] : []);
    }
    dropWhere(map, matches) {
        return this.#dropAll(map, Array.from(map).flatMap(([id, item]) => (matches(item) ? [id] : [])));
    }
    #dropAll(map, ids) {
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
    ownSet(set) {
        if (this.#free.has(set)) {
            return set;
        }
        const copy = new Set(set);
        this.#free.add(copy);
        return copy;
    }
    /** Leaves one map as it is from now on. */
    release(map) {
        this.#free.delete(map);
    }
    /** Leaves every map as it is from now on, as when somebody read the state. */
    releaseAll() {
        this.#free = new WeakSet();
    }
}
