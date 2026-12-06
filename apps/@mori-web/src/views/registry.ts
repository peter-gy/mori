/** Built-in pane views and the components loaded when each opens.
 *
 * @module
 */
import { Component } from "effect/ui";
import * as View from "@mori/view/View";

export const notebook = View.define({
  id: "notebook",
  title: "Notebook",
  description: "The document's cells in order, with their code and outputs.",
  icon: "notebook",
  defaultPane: { slot: "primary" },
  component: Component.lazy("NotebookView", () =>
    import("./notebook/NotebookView.ts").then((module) => module.NotebookView),
  ),
});

export const graph = View.define({
  id: "graph",
  title: "Graph",
  description: "Cell dependencies, engine handoffs, and result freshness.",
  icon: "graph",
  defaultPane: { slot: "companion" },
  component: Component.lazy("GraphView", () =>
    import("./graph/GraphView.ts").then((module) => module.GraphView),
  ),
});

export const flow = View.define({
  id: "flow",
  title: "Flow",
  description: "A compact strip of cells with their dependencies as arcs.",
  icon: "flow",
  component: Component.lazy("FlowView", () =>
    import("./flow/FlowView.ts").then((module) => module.FlowView),
  ),
});

export const lineage = View.define({
  id: "lineage",
  title: "Lineage",
  description: "The input revisions a cell's execution read.",
  icon: "lineage",
  component: Component.lazy("LineageView", () =>
    import("./lineage/LineageView.ts").then((module) => module.LineageView),
  ),
});

export const runs = View.define({
  id: "runs",
  title: "Runs",
  description: "Recent runs as timelines of their executions.",
  icon: "runs",
  component: Component.lazy("RunsView", () =>
    import("./runs/RunsView.ts").then((module) => module.RunsView),
  ),
});

export const variables = View.define({
  id: "variables",
  title: "Variables",
  description: "Bound names with types, previews and revisions.",
  icon: "variables",
  component: Component.lazy("VariablesView", () =>
    import("./variables/VariablesView.ts").then((module) => module.VariablesView),
  ),
});

export const freshness = View.define({
  id: "freshness",
  title: "Freshness",
  description: "Stale results and why they need rerunning.",
  icon: "freshness",
  component: Component.lazy("FreshnessView", () =>
    import("./freshness/FreshnessView.ts").then((module) => module.FreshnessView),
  ),
});

/** Source literals, runtime bindings, and execution prompts. */
export const inputs = View.define({
  id: "inputs",
  title: "Inputs",
  description: "Source literals, runtime bindings, and execution prompts.",
  icon: "sliders",
  defaultPane: {
    slot: "companion",
    priority: 10,
    when: [{ retained: "bindings" }, { retained: "prompts" }],
  },
  width: "compact",
  component: Component.lazy("InputsView", () =>
    import("./inputs/InputsView.ts").then((module) => module.InputsView),
  ),
});

/** Retained output from notebook executions. */
export const results = View.define({
  id: "results",
  title: "Results",
  description: "Browse the outputs and tables the document's cells produced.",
  icon: "results",
  component: Component.lazy("ResultsView", () =>
    import("./results/ResultsView.ts").then((module) => module.ResultsView),
  ),
});

/** Every cell's live result on an infinite canvas, arranged by the dependency graph. */
export const canvas = View.define({
  id: "canvas",
  title: "Canvas",
  description: "Every cell's results on a canvas, arranged by their dependencies.",
  icon: "canvas",
  component: Component.lazy("CanvasView", () =>
    import("./canvas/CanvasView.ts").then((module) => module.CanvasView),
  ),
});

/** Schema and relation inspection for notebooks that expose a database catalog. */
export const database = View.define({
  id: "database",
  title: "Database",
  description: "Inspect database schemas, tables, views, and their definitions.",
  icon: "database",
  readOperations: ["mori.sql.catalog"],
  defaultPane: { slot: "companion", priority: 20 },
  component: Component.lazy("DatabaseView", () =>
    import("./database/DatabaseView.ts").then((module) => module.DatabaseView),
  ),
});
