/** Source identity, health and sampled revisions published for a link cell. @module */
import { sx } from "@mori/design/sx";
import { space, text, tones } from "@mori/design/tokens.stylex";
import type * as Snapshot from "@mori/view/Snapshot";
import * as stylex from "@stylexjs/stylex";
import type { Html } from "effect/ui/html";

const styles = stylex.create({
  root: {
    fontSize: text.ui,
    overflowWrap: "anywhere",
    marginBlock: space.s2,
  },
  line: {
    marginBlock: space.s1,
    marginInline: 0,
  },
  message: {
    marginBlock: space.s1,
    marginInline: 0,
    color: tones.failed,
  },
});

/** Shows the latest sample per binding or the exact local revision a consumer read. */
export function LinkedSource<M>(
  h: Html.H<M>,
  link: Snapshot.Snapshot["links"][string],
  read?: Snapshot.Read,
) {
  return sx(h.div, stylex.attrs(styles.root))
    .attr("aria-label", "Linked source")
    .children(
      sx(h.p, stylex.attrs(styles.line)).children(
        h.strong.children(link.notebook?.path ?? link.locator),
        " · ",
        [link.grant, link.status].filter(Boolean).join(" · "),
      ),
      link.message !== null &&
        sx(h.p, stylex.attrs(styles.message)).children(link.message),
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
                sx(h.p, stylex.attrs(styles.line)).children(
                  "Sampled ",
                  h.code.children(sample.source_revision.execution_id),
                  ` · update ${sample.source_revision.update} · ${sample.captured_at}`,
                ),
            );
        }),
    );
}
