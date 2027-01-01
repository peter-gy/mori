const put = (runtime, request, bindings = []) => ({ _tag: "Put", runtime, bindings, request });
/** The state of a notebook that never started a runtime. */
export const none = { _tag: "None" };
/** The runtime when it has not ended. */
export function live(state) {
    return state._tag === "Starting" ||
        state._tag === "Ready" ||
        state._tag === "Stopping" ||
        state._tag === "Replacing"
        ? state
        : null;
}
/** The runtime's record as the stream shows it, kept after it ended. */
export function runtime(state) {
    switch (state._tag) {
        case "None":
        case "Closed":
            return null;
        case "Preparing":
            return state.previous._tag === "Ended" ? state.previous.runtime : null;
        case "Deleting": {
            const from = state.from._tag === "Preparing" ? state.from.previous : state.from;
            return from._tag === "Ended" ? from.runtime : null;
        }
        default:
            return state.runtime;
    }
}
/** The preparation under way, which no runtime adopted. */
export function preparation(state) {
    const from = state._tag === "Deleting" ? state.from : state;
    return from._tag === "Preparing" ? from.preparation : null;
}
/** Whether runtime `id` became ready, has ended, or left before it did either. */
export function settled(state, id) {
    const current = live(state);
    if (current === null) {
        return true;
    }
    switch (current._tag) {
        case "Starting":
            return current.runtime.id !== id;
        case "Ready":
            return true;
        case "Stopping":
            return current.runtime.id !== id || current.started;
        case "Replacing":
            return current.next.runtime.id !== id;
    }
}
/** Whether runtime `id` has ended or left the notebook. */
export const ended = (state, id) => live(state)?.runtime.id !== id;
/** Begins a preparation, which the starts that arrive while it runs share. */
export const prepare = (previous, preparation) => ({
    _tag: "Preparing",
    previous,
    preparation,
});
/** Gives up the preparation under way, if there is one. */
export function abandon(state) {
    if (state._tag === "Preparing") {
        return state.previous;
    }
    return state._tag === "Deleting" && state.from._tag === "Preparing"
        ? { _tag: "Deleting", from: state.from.previous }
        : state;
}
/** Publishes the runtime that adopts a finished preparation, in place of the last one. */
export const adopt = ({ previous }, next, decisions, request) => ({
    state: { _tag: "Starting", ...next, request, owed: false, decisions },
    published: [
        ...(previous._tag === "Ended"
            ? [{ _tag: "Removed", id: previous.runtime.id, request }]
            : []),
        put(next.runtime, request),
    ],
    released: [],
});
/** Takes on sending the `start` a prepared replacement is owed. */
export const claim = (state) => ({
    ...state,
    owed: false,
});
/** Ends a runtime whose `start` never went out, for a stop, so no backend is asked to. */
export function withdraw({ runtime, resources }, request, at) {
    const withdrawn = {
        ...runtime,
        state: { status: "ended", ended_at: at, outcome: { kind: "stopped" } },
    };
    return {
        state: { _tag: "Ended", runtime: withdrawn },
        published: [put(withdrawn, request)],
        released: [resources],
    };
}
/** Publishes how far a start has come. */
export function progress(state, message) {
    const runtime = {
        ...state.runtime,
        state: { status: "starting", message },
    };
    return {
        state: { ...state, runtime },
        published: [put(runtime, state.request)],
        released: [],
    };
}
/** Publishes the runtime ready, with the bindings it declares when it first is. */
export function ready(state, version, bindings) {
    const runtime = {
        ...state.runtime,
        marimo_version: version,
        state: { status: "ready" },
    };
    return {
        state: {
            _tag: "Ready",
            runtime,
            decisions: state.decisions,
            resources: state.resources,
        },
        published: [
            put(runtime, state._tag === "Starting" ? state.request : null, bindings),
        ],
        released: [],
    };
}
const halted = (runtime) => ({
    ...runtime,
    state: { status: "stopping" },
});
/** Stops the runtime, which drops the replacement a restart reserved. */
export function stop(state, request) {
    const { resources } = state;
    switch (state._tag) {
        case "Stopping":
            return { state: { ...state, request }, published: [], released: [] };
        case "Replacing":
            return {
                state: {
                    _tag: "Stopping",
                    runtime: state.runtime,
                    started: true,
                    request,
                    resources,
                },
                published: [],
                released: [state.next.resources],
            };
        default: {
            const runtime = halted(state.runtime);
            const started = state._tag === "Ready";
            return {
                state: { _tag: "Stopping", runtime, started, request, resources },
                published: [put(runtime, request)],
                released: [],
            };
        }
    }
}
/** Stops a ready runtime and reserves the one that takes over. */
export function restart({ runtime, resources, decisions }, next, request) {
    const stopping = halted(runtime);
    return {
        state: {
            _tag: "Replacing",
            runtime: stopping,
            request,
            resources,
            decisions,
            next,
        },
        published: [put(stopping, request)],
        released: [],
    };
}
/**
 * Ends the runtime. The replacement a restart reserved takes over at once and prepares,
 * and the backend is owed its `start` until then.
 */
export function end(state, outcome, at) {
    const runtime = {
        ...state.runtime,
        state: { status: "ended", ended_at: at, outcome },
    };
    const last = put(runtime, state._tag === "Ready" ? null : state.request);
    const released = [state.resources];
    if (state._tag !== "Replacing") {
        return { state: { _tag: "Ended", runtime }, published: [last], released };
    }
    const { next, request, decisions } = state;
    return {
        state: { _tag: "Starting", ...next, request, owed: true, decisions },
        published: [
            last,
            { _tag: "Removed", id: runtime.id, request },
            put(next.runtime, request),
        ],
        released,
    };
}
/** Ends a ready runtime that lost its namespace, and `next` takes over at once. */
export const reset = (state, message, at, next) => end(restart(state, next, null).state, { kind: "failed", message }, at);
/** Closes the notebook, which publishes no runtime afterwards. */
export function close(state, request) {
    const last = runtime(state);
    const current = live(state);
    return {
        state: { _tag: "Closed" },
        published: last === null ? [] : [{ _tag: "Removed", id: last.id, request }],
        released: current === null
            ? []
            : current._tag === "Replacing"
                ? [current.resources, current.next.resources]
                : [current.resources],
    };
}
