export const empty = () => ({
    complete: false,
    document: null,
    cells: new Map(),
    runs: new Set(),
    runtime: null,
});
/** Takes in one event of the stream, writing into what `maps` still owns. */
export const see = (shown, event, maps) => {
    switch (event.event) {
        case "reset":
            return empty();
        case "ready":
            return { ...shown, complete: true };
        case "document":
            return { ...shown, document: event.data.document };
        case "cell": {
            const { id, version } = event.data.cell;
            return { ...shown, cells: maps.own(shown.cells).set(id, version) };
        }
        case "cell.removed":
            return { ...shown, cells: maps.drop(shown.cells, event.data.id) };
        case "run":
            return shown.runs.has(event.data.run.id)
                ? shown
                : { ...shown, runs: maps.ownSet(shown.runs).add(event.data.run.id) };
        case "run.removed": {
            const runs = maps.ownSet(shown.runs);
            runs.delete(event.data.id);
            return { ...shown, runs };
        }
        case "runtime":
            return { ...shown, runtime: event.data.runtime };
        default:
            return shown;
    }
};
/** The document shown, when it is later than the one an edit answered with. */
const later = ({ complete, document }, reply) => complete && document !== null && document.version > reply.document.version
    ? document
    : null;
/** Whether a later document no longer holds what an edit made of its cells or their order. */
export const replacedEdit = (ordered) => (shown, reply) => {
    const document = later(shown, reply);
    return (document !== null &&
        ((ordered && document.order_etag !== reply.document.order_etag) ||
            Object.entries(reply.cells).some(([id, cell]) => (shown.cells.get(id) ?? null) !== (cell?.version ?? null))));
};
/** Whether a later document holds another app config than the one a request made. */
export const replacedConfig = (shown, reply) => {
    const document = later(shown, reply);
    return (document !== null && document.app_config_etag !== reply.document.app_config_etag);
};
/** Whether a later document is not the one a save stored. */
export const replacedSave = (shown, reply) => {
    const document = later(shown, reply);
    return document !== null && document.saved_etag !== reply.document.saved_etag;
};
/** Whether the run a request made was on show, so that asking again means another. */
export const knownRun = (shown, reply) => shown.runs.has(reply.id);
/** Whether the runtime a start made has ended, or another took its place. */
export const endedRuntime = ({ runtime }, reply) => runtime !== null &&
    (runtime.id === reply.id
        ? runtime.state.status === "ended"
        : Date.parse(runtime.created_at) > Date.parse(reply.created_at));
