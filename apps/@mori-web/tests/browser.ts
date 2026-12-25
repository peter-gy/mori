/**
 * What a browser keeps for its tabs, in memory.
 *
 * @module
 */
import * as TabStorage from "@mori/view/TabStorage";
import { Layer } from "effect";
import { SharedStorage } from "../src/components/SharedStorage.ts";
import { Locks } from "../src/views/notebook/DraftTabs.ts";

/** A browser's storage in memory, which takes `limit` characters a value. */
export const storage = (limit = Number.POSITIVE_INFINITY): Storage => {
  const kept = new Map<string, string>();
  return {
    get length() {
      return kept.size;
    },
    key: (index) => [...kept.keys()][index] ?? null,
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => {
      if (value.length > limit) {
        throw new Error("QuotaExceededError");
      }
      kept.set(key, value);
    },
    removeItem: (key) => void kept.delete(key),
    clear: () => kept.clear(),
  };
};

/** A lock manager as browsers have it, for exclusive locks. */
export const lockManager = (): Pick<LockManager, "request"> => {
  const tails = new Map<string, Promise<void>>();
  const request = <A>(
    name: string,
    options: LockOptions,
    granted: (lock: Lock | null) => A | PromiseLike<A>,
  ): Promise<A> => {
    const before = tails.get(name);
    if (options.ifAvailable === true && before !== undefined) {
      return Promise.resolve(granted(null));
    }
    const lock: Lock = { name, mode: "exclusive" };
    const work = (before ?? Promise.resolve()).then(() => {
      options.signal?.throwIfAborted();
      return granted(lock);
    });
    const tail = work
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        if (tails.get(name) === tail) {
          tails.delete(name);
        }
      });
    tails.set(name, tail);
    return options.signal === undefined
      ? work
      : Promise.race([
          work,
          new Promise<A>((_, reject) => {
            options.signal?.addEventListener("abort", () =>
              reject(new Error("AbortError")),
            );
          }),
        ]);
  };
  // SAFETY: `DraftTabs` always passes options, so the overload without them is unused.
  // @ts-expect-error The fake has one of the two overloads.
  return { request };
};

/** A tab of a browser that keeps drafts and changes. */
export const tab = () =>
  Layer.mergeAll(
    Layer.succeed(TabStorage.TabStorage, storage()),
    Layer.succeed(SharedStorage, storage()),
    Layer.succeed(Locks, lockManager()),
  );
