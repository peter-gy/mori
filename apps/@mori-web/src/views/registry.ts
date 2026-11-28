/** Built-in pane views and the components loaded when each opens.
 *
 * @module
 */
import { Component } from "@effect/ui";
import * as View from "@mori/view/View";

export const notebook = View.define({
  id: "notebook",
  title: "Notebook",
  description: "Cells to read, edit and run, with their outputs.",
  icon: "notebook",
  component: Component.lazy("NotebookView", () =>
    import("./notebook/NotebookView.ts").then((module) => module.NotebookView),
  ),
});

export const graph = View.define({
  id: "graph",
  title: "Graph",
  description: "Cell dependencies, engine handoffs, and result freshness.",
  icon: "graph",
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
  description: "Stale results with the reason for each, and a way to rerun them.",
  icon: "freshness",
  component: Component.lazy("FreshnessView", () =>
    import("./freshness/FreshnessView.ts").then((module) => module.FreshnessView),
  ),
});
