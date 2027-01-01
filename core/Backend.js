import { Data, Schema } from "effect";
/** A backend failure that is not the client's to resolve. */
export class BackendError extends Schema.TaggedError()("@mori/core/BackendError", {
    message: Schema.String,
}) {
}
/** Constructors and matchers for {@link Event}. */
export const Event = Data.taggedEnum();
/** Constructors and matchers for {@link Rehearsed}. */
export const Rehearsed = Data.taggedEnum();
/**
 * The operations that need an optional command of the backend, each with that command.
 *
 * This is the one place that ties the two together, for what a host offers and for what
 * its notebooks list.
 */
const commands = {
    "runtime.execute": "execute",
    "input.reply": "replyInput",
    "mori.relation.query": "queryRelation",
    "mori.relation.export": "exportRelation",
    "mori.binding.commit": "commitBinding",
    "mori.cell.try": "rehearse",
    "mori.result.solve": "solve",
    "mori.value.read": "readValue",
};
/** The optional commands behind `operations`, such as the ones a host offers. */
export const commandsFor = (operations) => Object.entries(commands).flatMap(([operation, name]) => operations.includes(operation) ? [name] : []);
/** The optional commands that a backend has. */
export const commandsOf = (backend) => Object.values(commands).filter((name) => backend[name] !== undefined);
/** `backend` without the optional commands that `has` leaves out. */
export const only = (backend, has) => ({
    ...backend,
    ...Object.fromEntries(commandsOf(backend)
        .filter((name) => !has.includes(name))
        .map((name) => [name, undefined])),
});
/** Whether a backend with the commands in `has` serves each operation that needs one. */
export const serves = (has) => Object.fromEntries(Object.entries(commands).map(([operation, name]) => [
    operation,
    has.includes(name),
]));
