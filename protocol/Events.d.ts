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
import type { ObjectDefinition } from "../marimo/Objects.js";
/** The names of the events `object` declares, its whole record's first. */
export declare const eventNames: (object: ObjectDefinition) => ReadonlyArray<string>;
/** The kind of object an event is about, so `cell.removed` is a `cell` event. */
export declare function kindOf(event: string): string;
