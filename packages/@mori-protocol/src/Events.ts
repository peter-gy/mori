/**
 * The stream events an object definition declares, and the object an event is about.
 *
 * A host publishes an object's whole record under its kind. A definition may also
 * declare a patch, a message, and a removal, each under the kind and a suffix. Hosts
 * and clients ask this module for those names, so a stream carries, filters, and
 * recognizes every event its definitions declare.
 *
 * @module
 */
import type { ObjectDefinition } from "@marimo-team/host-protocol/Objects";

/** The suffix each operation of an object definition adds to the object's kind. */
const suffixes = { patch: ".patched", post: ".posted", delete: ".removed" } as const;

/** The names of the events `object` declares, its whole record's first. */
export const eventNames = (object: ObjectDefinition): ReadonlyArray<string> => [
  object.kind,
  ...(object.patch === undefined ? [] : [object.kind + suffixes.patch]),
  ...(object.post === undefined ? [] : [object.kind + suffixes.post]),
  ...(object.delete === true ? [object.kind + suffixes.delete] : []),
];

/** The kind of object an event is about, so `cell.removed` is a `cell` event. */
export function kindOf(event: string): string {
  const suffix = Object.values(suffixes).find((name) => event.endsWith(name));
  return suffix === undefined ? event : event.slice(0, -suffix.length);
}
