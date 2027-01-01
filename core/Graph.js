/** Every live value a cell declares, as the whole cell or among other code. */
export const livesOf = ({ form, lives }) => form?.kind === "live" ? [{ ...form, read: false }] : (lives ?? []);
const error = (source, kind, message, at, related = []) => ({ source, kind, severity: "error", message, range: at, related });
/**
 * Analyzes every cell of one revision.
 *
 * `cells` reads one cell, or holds the readings already made, by cell id.
 */
export function analyze(document, cells, options) {
    const sources = new Map();
    const owners = new Map();
    for (const cell of document.cells.values()) {
        const parsed = typeof cells === "function" ? cells(cell.code) : cells.get(cell.id);
        if (parsed === undefined) {
            continue;
        }
        sources.set(cell.id, parsed);
        for (const name of parsed.defs) {
            owners.set(name, [...(owners.get(name) ?? []), cell.id]);
        }
    }
    const refs = new Map();
    const parents = new Map();
    const diagnostics = new Map();
    // A value that crossed from another engine or a live input is data, so a call
    // never resolves to it.
    const callable = new Set([...owners].flatMap(([name, definers]) => definers.some((cellId) => {
        const source = sources.get(cellId);
        return (source?.form?.kind !== "load" &&
            !(source !== undefined && livesOf(source).some((live) => live.name === name)));
    })
        ? [name]
        : []));
    for (const { id } of document.cells.values()) {
        const parsed = sources.get(id);
        const names = [
            ...(parsed?.reads ?? []).filter((name) => !options.isPrivate(name) && (owners.has(name) || !options.provided(name))),
            ...(parsed?.calls ?? []).filter((name) => !options.isPrivate(name) && callable.has(name)),
        ];
        const from = new Set(names.flatMap((name) => owners.get(name) ?? []));
        from.delete(id);
        refs.set(id, names);
        parents.set(id, [...from]);
        diagnostics.set(id, [
            ...(parsed?.error ? [parsed.error] : []),
            ...(parsed?.findings ?? []),
            ...(parsed === undefined ? [] : livesOf(parsed)).flatMap(({ name, problem }) => problem === null
                ? []
                : [
                    error(options.source, "invalid-live-value", problem, parsed?.sites?.get(name) ?? null),
                ]),
            ...(parsed?.form && parsed.form.kind !== "live" && !options.spool
                ? [
                    error(options.source, "spool-unavailable", "This host has no spool, so " + options.transfer + " cannot run here", null),
                ]
                : []),
        ]);
    }
    for (const [name, definers] of owners) {
        if (definers.length < 2) {
            continue;
        }
        const related = definers.map((cellId) => ({
            cell_id: cellId,
            range: sources.get(cellId)?.sites?.get(name) ?? null,
            message: "Defines " + name,
        }));
        for (const cellId of definers) {
            diagnostics
                .get(cellId)
                ?.push(error(options.source, "multiple-definitions", "Multiple cells define " + name, sources.get(cellId)?.sites?.get(name) ?? null, related));
        }
    }
    const order = [...document.cells.values()].map((cell) => cell.id);
    for (const found of cycles(parents)) {
        const members = order.filter((id) => found.includes(id));
        const related = members.flatMap((child) => members.flatMap((parent) => {
            if (!(parents.get(child) ?? []).includes(parent)) {
                return [];
            }
            const through = (refs.get(child) ?? []).filter((name) => (owners.get(name) ?? []).includes(parent));
            return [
                {
                    cell_id: child,
                    range: null,
                    message: "Depends on " + parent + " through " + through.join(", "),
                },
            ];
        }));
        for (const member of members) {
            diagnostics
                .get(member)
                ?.push(error(options.source, "cycle-dependencies", "These cells depend on each other", null, related));
        }
    }
    const analysis = {};
    for (const id of sources.keys()) {
        analysis[id] = {
            defs: sources.get(id)?.defs ?? [],
            refs: refs.get(id) ?? [],
            parents: parents.get(id) ?? [],
            diagnostics: diagnostics.get(id) ?? [],
        };
    }
    return { cells: analysis, sources };
}
/**
 * The cells that depend on each other, as strongly connected sets of two or more and
 * cells that are their own parent.
 */
export function cycles(parents) {
    const index = new Map();
    const low = new Map();
    const stack = [];
    const active = new Set();
    const found = [];
    const visit = (id) => {
        const at = index.size;
        index.set(id, at);
        low.set(id, at);
        stack.push(id);
        active.add(id);
        for (const parent of parents.get(id) ?? []) {
            if (!index.has(parent)) {
                visit(parent);
                low.set(id, Math.min(low.get(id) ?? at, low.get(parent) ?? at));
            }
            else if (active.has(parent)) {
                low.set(id, Math.min(low.get(id) ?? at, index.get(parent) ?? at));
            }
        }
        if (low.get(id) !== at) {
            return;
        }
        const members = [];
        for (let member = stack.pop(); member !== undefined; member = stack.pop()) {
            active.delete(member);
            members.push(member);
            if (member === id) {
                break;
            }
        }
        if (members.length > 1 || (parents.get(id) ?? []).includes(id)) {
            found.push(members);
        }
    };
    for (const id of parents.keys()) {
        if (!index.has(id)) {
            visit(id);
        }
    }
    return found;
}
/** The first error diagnostic on a cell, which keeps it from running. */
export const blocking = (analysis) => analysis?.diagnostics.find((diagnostic) => diagnostic.severity === "error");
/**
 * Orders cells so each comes after its parents, breaking ties by document order.
 *
 * The cells of a cycle, which all fail with its diagnostic, follow no such order.
 */
export function topological(graph, selected, order) {
    const sorted = [];
    const seen = new Set();
    const visit = (id) => {
        if (seen.has(id) || !selected.has(id)) {
            return;
        }
        seen.add(id);
        for (const parent of graph.cells[id]?.parents ?? []) {
            visit(parent);
        }
        sorted.push(id);
    };
    for (const id of order) {
        visit(id);
    }
    return sorted;
}
/** Follows `next` from `roots`, and answers every cell it reaches. */
function reach(roots, next) {
    const found = new Set();
    const queue = [...roots];
    for (const id of queue) {
        for (const reached of next(id)) {
            if (!found.has(reached)) {
                found.add(reached);
                queue.push(reached);
            }
        }
    }
    return found;
}
/** The cells that read from each cell. */
function childrenOf(graph) {
    const children = new Map();
    for (const [id, cell] of Object.entries(graph.cells)) {
        for (const parent of cell.parents ?? []) {
            children.set(parent, [...(children.get(parent) ?? []), id]);
        }
    }
    return children;
}
/** The cells that read, directly or not, from any of `roots`. */
export function descendants(graph, roots) {
    const children = childrenOf(graph);
    return reach(roots, (id) => children.get(id) ?? []);
}
/** The cells that any of `roots` reads from, directly or not. */
export const ancestors = (graph, roots) => reach(roots, (id) => graph.cells[id]?.parents ?? []);
/** Whether two names hold the same revision, or are both unbound. */
export const sameRevision = (a, b) => (a ?? null) === null || (b ?? null) === null
    ? (a ?? null) === (b ?? null)
    : a?.execution_id === b?.execution_id && a?.update === b?.update;
/**
 * Answers whether a cell's result still holds for `document` once a run evaluates the
 * cells in `rerun`.
 *
 * It holds as long as the host protocol calls it current and its cell could give it again.
 * Cells of a cycle are never current.
 */
export function currency({ last, revision, binder }, document, graph, rerun = new Set()) {
    const known = new Map();
    const isCurrent = (id) => {
        const answered = known.get(id);
        if (answered !== undefined) {
            return answered;
        }
        known.set(id, false);
        const cell = document.cells.get(id);
        const before = last(id);
        const analysis = graph.cells[id];
        const refs = new Set(analysis?.refs);
        const current = !rerun.has(id) &&
            cell !== undefined &&
            before?.outcome === "succeeded" &&
            analysis !== undefined &&
            !cell.config.disabled &&
            blocking(analysis) === undefined &&
            before.fingerprint === cell.code_fingerprint &&
            before.created === cell.created &&
            [...refs].every((name) => Object.hasOwn(before.inputs, name)) &&
            Object.entries(before.inputs).every(([name, read]) => {
                const binding = binder(name);
                return (sameRevision(revision(name), read) &&
                    // An execution can record a name that the analysis leaves out, as marimo's does
                    // for a builtin such as `max`. That holds while no cell binds the name.
                    (refs.has(name) || read === null) &&
                    // The cell that bound the name may define it no more, and is no parent then.
                    (binding === undefined || isCurrent(binding)));
            }) &&
            analysis.defs.every((name) => binder(name) === id) &&
            (analysis.parents ?? []).every(isCurrent);
        known.set(id, current);
        return current;
    };
    return isCurrent;
}
/**
 * The cells of `document` that a run skipped with the code they have, each with what it
 * read then.
 *
 * An engine may read more into a cell while another one is broken, such as a name that
 * only its text mentions. It no longer refers to that name once the other cell is mended,
 * but still waits for it.
 */
export function waiting({ last }, document) {
    return new Map([...document.cells.values()].flatMap(({ id, code_fingerprint, created }) => {
        const before = last(id);
        return before?.outcome === "skipped" &&
            before.fingerprint === code_fingerprint &&
            before.created === created
            ? [[id, new Set(Object.keys(before.inputs))]]
            : [];
    }));
}
/**
 * What one runtime's executions left: which cell bound each name at which revision, and
 * what each cell's last successful execution read.
 *
 * The methods that take names out answer them, so the engine drops their values too.
 */
export class Results {
    #owners = new Map();
    #revisions = new Map();
    #last = new Map();
    #executed = {
        last: (cellId) => this.#last.get(cellId),
        revision: (name) => this.#revisions.get(name),
        binder: (name) => this.#owners.get(name)?.id,
    };
    /** The revision `name` holds, or undefined while it is unbound. */
    revision(name) {
        return this.#revisions.get(name);
    }
    /** The revisions `names` hold now, as an execution's `depends_on` records them. */
    inputs(names) {
        return Object.fromEntries([...names].map((name) => [name, this.#revisions.get(name) ?? null]));
    }
    /** Records that an execution of `cell` bound `name`. */
    bind(name, cell, executionId) {
        this.#owners.set(name, { id: cell.id, created: cell.created });
        this.#revisions.set(name, { execution_id: executionId, update: 0 });
    }
    /** Advances the revision of a bound name whose value changed, or answers false. */
    update(name) {
        const revision = this.#revisions.get(name);
        if (revision === undefined) {
            return false;
        }
        this.#revisions.set(name, { ...revision, update: revision.update + 1 });
        return true;
    }
    /** Records that an execution of `cell` succeeded after reading `inputs`. */
    succeed(cell, inputs) {
        this.#last.set(cell.id, {
            outcome: "succeeded",
            fingerprint: cell.code_fingerprint,
            created: cell.created,
            inputs,
        });
    }
    /** Records that a run skipped `cell`, which read `names` then. */
    skip(cell, names) {
        this.#last.set(cell.id, {
            outcome: "skipped",
            fingerprint: cell.code_fingerprint,
            created: cell.created,
            inputs: this.inputs(names),
        });
    }
    /** The cells that a run skipped, as {@link waiting} says. */
    waiting(document) {
        return waiting(this.#executed, document);
    }
    /** Drops the results of cells a run plans, whose executions retire, with their names. */
    release(cellIds) {
        for (const id of cellIds) {
            this.#last.delete(id);
        }
        return this.#unbind((_name, owner) => cellIds.has(owner.id));
    }
    /**
     * Drops the results of cells that left `document`, and the names whose cell left it
     * or, given the document's `graph`, no longer defines them. A cell deleted and created
     * again under its id left it.
     */
    prune(document, graph) {
        const holds = (id, created) => document.cells.get(id)?.created === created;
        for (const [id, { created }] of this.#last) {
            if (!holds(id, created)) {
                this.#last.delete(id);
            }
        }
        return this.#unbind((name, owner) => !holds(owner.id, owner.created) ||
            (graph !== undefined && !(graph.cells[owner.id]?.defs ?? []).includes(name)));
    }
    /** Whether a cell's result still holds, as {@link currency} says. */
    currency(document, graph, rerun) {
        return currency(this.#executed, document, graph, rerun);
    }
    /**
     * Whether `cellIds` and every cell above them ran the code that `document` has, on the
     * revisions that the names they refer to hold now.
     *
     * It is less strict than {@link currency}, for which a result is outdated also when it
     * read a name that a better reading of the same code no longer finds in it.
     */
    hold(document, graph, cellIds) {
        const above = new Set(cellIds);
        for (const id of above) {
            const cell = document.cells.get(id);
            const last = this.#last.get(id);
            const analysis = graph.cells[id];
            if (cell === undefined ||
                last?.outcome !== "succeeded" ||
                analysis === undefined ||
                last.fingerprint !== cell.code_fingerprint ||
                last.created !== cell.created ||
                !analysis.refs.every((name) => Object.hasOwn(last.inputs, name) &&
                    sameRevision(this.#revisions.get(name), last.inputs[name])) ||
                !analysis.defs.every((name) => this.#owners.get(name)?.id === id)) {
                return false;
            }
            analysis.parents?.forEach((parent) => above.add(parent));
        }
        return true;
    }
    #unbind(leaves) {
        const gone = [...this.#owners].flatMap(([name, owner]) => leaves(name, owner) ? [name] : []);
        for (const name of gone) {
            this.#owners.delete(name);
            this.#revisions.delete(name);
        }
        return gone;
    }
}
/**
 * Selects the cells of a run, and those among them that wait for a manual cell, each with
 * that cell.
 *
 * A manual cell joins only when the run names it. A dependent that would wait for one, or
 * read from a cell that waits, stays out of the run and keeps its last result, so only a
 * cell that the run names can wait, or one that such a cell needs.
 */
export function select(graph, { requested, dependents, manual, needs }) {
    const named = new Set(requested);
    const isHeld = (id) => manual(id) && !named.has(id);
    let joined = reach(named, (id) => [...dependents(id)].filter((dependent) => !isHeld(dependent)));
    let selected = new Set([...named, ...joined]);
    let waiting = new Map();
    for (;;) {
        const { size } = selected;
        const isNeeded = needs(new Set(selected));
        // It goes on through the parents that join, so a chain takes one round.
        for (const id of selected) {
            for (const parent of graph.cells[id]?.parents ?? []) {
                if (selected.has(parent) || !isNeeded(id, parent)) {
                    continue;
                }
                if (!isHeld(parent)) {
                    selected.add(parent);
                }
                else if (!waiting.has(id)) {
                    waiting.set(id, parent);
                }
            }
        }
        if (selected.size > size) {
            continue;
        }
        const below = descendants(graph, waiting.keys());
        // Without these the run may need fewer ancestors, so it starts from the others.
        const kept = [...joined].filter((id) => !waiting.has(id) && !below.has(id));
        if (kept.length === joined.size) {
            return { selected, waiting };
        }
        joined = new Set(kept);
        selected = new Set([...named, ...joined]);
        waiting = new Map();
    }
}
/**
 * The cells a run evaluates, in order: the requested ones, with `autorun` the cells that
 * read from them or were skipped while they did, and every ancestor whose result is not
 * current or that reads from a cell the run evaluates. {@link select} says what becomes of
 * the manual cells, which `graph.sources` names.
 *
 * `joins` answers whether such an ancestor runs though nobody named it. When it answers
 * false, the cells below still run, on what the names they read hold. Defaults to every
 * ancestor.
 */
export function plan(run, graph, results, onCellChange, joins = () => true) {
    const children = childrenOf(graph);
    const skippedBefore = results.waiting(run.document);
    const manual = (id) => graph.sources.get(id)?.manual ?? null;
    const { selected, waiting } = select(graph, {
        requested: run.cellIds,
        dependents: (id) => {
            if (onCellChange === "lazy") {
                return [];
            }
            const defs = graph.cells[id]?.defs ?? [];
            return [
                ...(children.get(id) ?? []),
                ...[...skippedBefore].flatMap(([reader, names]) => defs.some((name) => names.has(name)) ? [reader] : []),
            ];
        },
        manual: (id) => manual(id) !== null,
        needs: (cells) => {
            const isCurrent = results.currency(run.document, graph, cells);
            return (_id, parent) => !isCurrent(parent) && joins(parent);
        },
    });
    return {
        cells: topological(graph, selected, [...run.document.cells.keys()]).flatMap((id) => run.document.cells.get(id) ?? []),
        waiting: new Map([...waiting].flatMap(([id, ancestor]) => {
            const cause = run.document.cells.get(ancestor)?.id;
            return cause === undefined
                ? []
                : [[id, { reason: "manual", cause, does: manual(cause) ?? "" }]];
        })),
    };
}
/** The reasons that are known before a run evaluates anything, the lasting one first. */
const known = ["disabled", "manual"];
/**
 * The reason a cell gives when several of its parents did not complete.
 *
 * A disabled cell comes before a manual one, and both before a cell that failed, since
 * mending that one would not let the cell run. It depends on no order in which the parents
 * ended.
 */
export const foremost = (skips) => known.flatMap((reason) => skips.find((skip) => skip.reason === reason) ?? [])[0] ??
    skips[0];
/**
 * Whether a run skips `cell`, given the ancestors in `ended` that failed or were skipped,
 * and the cells that wait for a manual one, as {@link plan} answers them.
 *
 * A cell's own blocking diagnostic comes before the skips of its parents, so every
 * member of a cycle fails with its diagnostic.
 */
export function skip(cell, analysis, ended, waiting = new Map()) {
    if (cell.config.disabled) {
        return { reason: "disabled", cause: cell.id };
    }
    const waits = waiting.get(cell.id);
    if (waits !== undefined) {
        return waits;
    }
    if (blocking(analysis) !== undefined) {
        return undefined;
    }
    return foremost((analysis?.parents ?? []).flatMap((parent) => ended.get(parent) ?? []));
}
/**
 * The outcome of a cell a run skipped, whose `parents` it reads from.
 *
 * The cause can lie further up, so the outcome says that the cell reads from it only when
 * it is a parent.
 */
export function skipped({ reason, cause, does = "changes something outside the document" }, cellId, parents) {
    if (cause === cellId) {
        return { kind: "skipped", reason, message: "This cell is disabled.", related: [] };
    }
    const isParent = parents.includes(cause);
    return {
        kind: "skipped",
        reason,
        message: reason === "manual"
            ? `Cell ${cause} ${does}, so it runs only when a run names it.`
            : reason === "disabled"
                ? isParent
                    ? "A cell this one reads from is disabled."
                    : "A cell above this one is disabled."
                : "A cell this one reads from did not complete.",
        related: [
            {
                cell_id: cause,
                range: null,
                message: reason === "manual"
                    ? "Runs only when a run names it"
                    : reason === "disabled"
                        ? "Is disabled"
                        : "Did not complete",
            },
            ...(isParent ? [{ cell_id: cellId, range: null, message: "Reads from it" }] : []),
        ],
    };
}
/** The outcome of a cell its own diagnostic keeps from running. */
export const diagnosed = (diagnostic) => ({
    kind: "failed",
    error: { ...diagnostic, name: null, traceback: null },
});
