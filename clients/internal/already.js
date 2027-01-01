/** What a host fills in for the settings a cell leaves out. */
const defaults = {
    column: null,
    disabled: false,
    hide_code: false,
    expand_output: false,
};
/** The source as hosts keep it, with one kind of line end. */
const lines = (code) => code.replaceAll(/\r\n?/g, "\n");
/** Whether a cell is what a change writes, with everything the change leaves out. */
const isAs = (cell, { code, name = "_", config = {} }) => {
    const wanted = new Map(Object.entries({ ...defaults, ...config }));
    const settings = Object.entries(cell.config);
    return (cell.code === lines(code) &&
        cell.name === name &&
        settings.length === wanted.size &&
        settings.every(([key, value]) => wanted.get(key) === value));
};
const sameOrder = (a, b) => a.length === b.length && a.every((id, index) => id === b[index]);
/** The stale change against the document as it is, or null when it asks for another one. */
const current = (change, { cell, document }) => {
    switch (change.kind) {
        case "create_cell":
        case "replace_cell":
            return cell !== null && isAs(cell, change.cell)
                ? { kind: "replace_cell", base_etag: cell.etag, cell: change.cell }
                : null;
        case "set_order":
            return sameOrder(change.order, document.order)
                ? { ...change, base_etag: document.order_etag }
                : null;
        case "delete_cell":
            return null;
    }
};
/**
 * What is left to ask for once the stale change is taken as done, or null when the
 * document holds something else in its place.
 */
export const rest = (changes, stale) => {
    const change = changes[stale.index];
    if (change === undefined) {
        return null;
    }
    if (change.kind === "delete_cell" && stale.cell === null) {
        return {
            request: changes.filter((other) => other !== change),
            deleted: change.id,
        };
    }
    const next = current(change, stale);
    return next === null
        ? null
        : {
            request: changes.map((other) => (other === change ? next : other)),
            deleted: null,
        };
};
/** A stale configuration against the app config as it is, or null when that differs. */
export const configured = (request, { document }) => {
    const config = document.app_config;
    const holds = Object.entries(request.set ?? {}).every(([key, value]) => Object.hasOwn(config, key) &&
        JSON.stringify(config[key]) === JSON.stringify(value)) && !(request.remove ?? []).some((key) => Object.hasOwn(config, key));
    return holds
        ? { request: { ...request, base_etag: document.app_config_etag }, deleted: null }
        : null;
};
