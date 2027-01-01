/** The suffix each operation of an object definition adds to the object's kind. */
const suffixes = { patch: ".patched", post: ".posted", delete: ".removed" };
/** The names of the events `object` declares, its whole record's first. */
export const eventNames = (object) => [
    object.kind,
    ...(object.patch === undefined ? [] : [object.kind + suffixes.patch]),
    ...(object.post === undefined ? [] : [object.kind + suffixes.post]),
    ...(object.delete === true ? [object.kind + suffixes.delete] : []),
];
/** The kind of object an event is about, so `cell.removed` is a `cell` event. */
export function kindOf(event) {
    const suffix = Object.values(suffixes).find((name) => event.endsWith(name));
    return suffix === undefined ? event : event.slice(0, -suffix.length);
}
