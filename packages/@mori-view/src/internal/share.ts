/**
 * Keeps the identity of what did not change between two values of plain data.
 *
 * @module
 */
import { Predicate, Struct } from "effect";

/** Whether `value` is an object literal, or a record without a prototype. */
const isPlain = <T extends object>(value: T) => {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const idOf = <T>(value: T) =>
  Predicate.hasProperty(value, "id") && Predicate.isString(value.id)
    ? value.id
    : undefined;

function shareItems<T>(
  previous: ReadonlyArray<T>,
  next: ReadonlyArray<T>,
): ReadonlyArray<T> {
  // A record keeps its place in most changes, so the lookup by id is built only once
  // one moved.
  let byId: ReadonlyMap<string, T> | undefined;
  const counterpart = (item: T, index: number) => {
    const id = idOf(item);
    if (id === undefined || idOf(previous[index]) === id) {
      return previous[index];
    }
    byId ??= new Map(
      previous.flatMap((candidate) => {
        const key = idOf(candidate);
        return key === undefined ? [] : [[key, candidate] as const];
      }),
    );
    return byId.get(id);
  };
  const shared = next.map((item, index) => share(counterpart(item, index), item));

  return shared.length === previous.length &&
    shared.every((item, index) => Object.is(item, previous[index]))
    ? previous
    : shared;
}

function shareRecord<T extends object>(previous: T, next: T): T {
  const keys = Struct.keys(next);
  let same = keys.length === Object.keys(previous).length;
  const entries = keys.map((key) => {
    const value = share(previous[key], next[key]);
    same &&= Object.is(value, previous[key]) && Object.hasOwn(previous, key);
    return [key, value] as const;
  });
  if (same) {
    return previous;
  }
  // `fromEntries` defines each key, so one a host names `__proto__` stays a key.
  const shared = Object.fromEntries(entries);
  // SAFETY: `shared` has the keys of `next`, each with its value or one equal to it.
  // @ts-expect-error `fromEntries` forgets which value belongs to which key.
  return shared;
}

/**
 * `next`, with each part that equals its counterpart in `previous` replaced by that
 * counterpart, down to `previous` itself when nothing changed.
 *
 * Views compare by identity, so what one event left alone draws nothing again. Records
 * with an `id` are matched by it, and other items by their place. Only arrays and plain
 * objects are looked into.
 */
export function share<T>(previous: T | undefined, next: T): T {
  if (previous === undefined || Object.is(previous, next)) {
    return next;
  }
  if (Array.isArray(previous) && Array.isArray(next)) {
    const shared: ReadonlyArray<unknown> = shareItems(previous, next);
    // SAFETY: `shared` holds the items of `next`, each itself or one equal to it.
    // @ts-expect-error `Array.isArray` forgets the item type of `T`.
    return shared;
  }
  return Predicate.isObject(previous) &&
    Predicate.isObject(next) &&
    isPlain(previous) &&
    isPlain(next)
    ? shareRecord(previous, next)
    : next;
}
