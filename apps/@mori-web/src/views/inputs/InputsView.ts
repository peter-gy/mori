/** Source parameters, live bindings, and pending prompts for the selected notebook. @module */
import { Html } from "effect/ui/html";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { BindingEditor } from "./BindingEditor.ts";
import { InputPrompt } from "./InputPrompt.ts";
import { SourceParameter } from "./SourceParameter.ts";
import "./inputs.css";

const emptyText = (snapshot: Snapshot.Snapshot) => {
  if (snapshot.runtime?.status === "starting") {
    return "Starting the runtime…";
  }
  if (snapshot.runtime?.status === "stopping") {
    return "Stopping the runtime…";
  }
  if (
    snapshot.runtime?.status !== "ready" &&
    snapshot.operations.includes("mori.binding.commit")
  ) {
    if (Snapshot.canRun(snapshot) && snapshot.cells.length > 0) {
      return "Run the document to see its live bindings.";
    }
    if (snapshot.operations.includes("runtime.start")) {
      return "Start the runtime to see its live bindings.";
    }
  }
  return "This document has no inputs to show.";
};

/** Renders the notebook's inputs as their host publishes them. */
export const InputsView = Html.component({
  name: "InputsView",
  props: View.Props,
  model: Schema.Null,
  message: Schema.Never,
  events: View.Events,
  queries: {
    notebook: {
      query: Notebook.Live,
      args: ({ props }) => View.target(props),
      restore: false,
      dropPrevious: true,
    },
  },
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    AsyncResult.match(h.queries.notebook, {
      onInitial: () => h.p.class("view-empty").children("Connecting to the document…"),
      onFailure: (failure) =>
        h.p.class("view-empty").children(Notebook.stopped(failure).message),
      onSuccess: ({ value: snapshot }) => {
        const ready = Notebook.ready(h.queries.notebook) !== undefined;
        const awaited = Snapshot.awaited(snapshot);
        const { bindings, prompts } = snapshot;
        const sources = snapshot.cells.filter(
          (cell) => cell.code !== null && cell.parameters.length > 0,
        );
        const target = View.target(h.props);
        const edit = snapshot.operations.includes("notebook.edit");
        const run = Snapshot.canRun(snapshot);
        const save = snapshot.operations.includes("notebook.save");
        const commit = Snapshot.canCommitBinding(snapshot);
        const reply = Snapshot.canReply(snapshot);
        if (sources.length === 0 && bindings.length === 0 && prompts.length === 0) {
          return h.p
            .class("view-empty")
            .children(
              ready ? emptyText(snapshot) : "Waiting for the document’s inputs…",
            );
        }
        return h.div.class("binding-list").children(
          sources.length > 0 &&
            h.section
              .key("source-parameters")
              .class("input-group")
              .attr("aria-label", "Source parameters")
              .children(
                h.h2.children("Source parameters"),
                sources.map((cell) =>
                  h.div
                    .key(cell.id)
                    .class("input-source")
                    .children(
                      cell.parameters.map((parameter) =>
                        SourceParameter(h, {
                          key: JSON.stringify([cell.id, parameter.name]),
                          props: {
                            target,
                            cell,
                            parameter,
                            writable: edit,
                            ready,
                            run,
                            save,
                          },
                        }),
                      ),
                    ),
                ),
              ),
          bindings.length > 0 &&
            h.section
              .key("live-bindings")
              .class("input-group")
              .attr("aria-label", "Live bindings")
              .children(
                h.h2.children("Live bindings"),
                bindings.map((binding) =>
                  BindingEditor(h, {
                    key: JSON.stringify([binding.runtime_id, binding.id]),
                    props: { target, binding, writable: commit, ready, awaited },
                  }),
                ),
              ),
          prompts.length > 0 &&
            h.section
              .key("pending-prompts")
              .class("input-group")
              .attr("aria-label", "Pending prompts")
              .children(
                h.h2.children("Pending prompts"),
                prompts.map(({ input, cell }) =>
                  h.div
                    .key(input.id)
                    .class("input-request")
                    .children(
                      h.span
                        .class("input-request-cell")
                        .children(
                          cell === null
                            ? "Scratch execution"
                            : (Snapshot.cell(snapshot, cell)?.label ?? cell),
                        ),
                      InputPrompt(h, {
                        key: input.id,
                        props: { target, input, writable: reply, ready },
                      }),
                    ),
                ),
              ),
        );
      },
    }),
});
