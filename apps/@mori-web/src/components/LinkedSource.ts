/** Source identity, health and sampled revisions published for a link cell. @module */
import type { Html } from "@effect/ui/html";
import type * as Snapshot from "@mori/view/Snapshot";
import "./linked-source.css";

/** Shows the latest sample per binding or the exact local revision a consumer read. */
export function LinkedSource<M>(
  h: Html.H<M>,
  link: Snapshot.Snapshot["links"][string],
  read?: Snapshot.Read,
) {
  return h.div
    .class("linked-source")
    .attr("aria-label", "Linked source")
    .children(
      h.p.children(
        h.strong.children(link.notebook?.path ?? link.locator),
        " · ",
        [link.grant, link.status].filter(Boolean).join(" · "),
      ),
      link.message !== null &&
        h.p.class("linked-source-message").children(link.message),
      Object.entries(link.names)
        .filter(([local]) => !read || local === read.name)
        .map(([local, binding]) => {
          const sample = read
            ? binding.samples.findLast(
                ({ local_revision }) =>
                  local_revision.execution_id === read.revision?.execution &&
                  local_revision.update === read.revision.update,
              )
            : binding.samples.at(-1);
          return h.div
            .key(local)
            .children(
              h.code.children(binding.source),
              " · ",
              binding.state,
              " · ",
              binding.freshness,
              sample !== undefined &&
                sample.depth > 1 &&
                ` · ${sample.depth} links from its source`,
              sample &&
                h.p.children(
                  "Sampled ",
                  h.code.children(sample.source_revision.execution_id),
                  ` · update ${sample.source_revision.update} · ${sample.captured_at}`,
                ),
            );
        }),
    );
}
