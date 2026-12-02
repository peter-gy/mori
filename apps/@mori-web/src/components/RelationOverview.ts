/** Shows the distributions for columns visible in the result inspector. @module */
import { Mount } from "@effect/ui";
import { Html } from "@effect/ui/html";
import type * as Relations from "@mori/protocol/Relations";
import { Effect, Queue, Stream } from "effect";

/** Reports the columns whose cards intersect the viewport and their scroll container. */
export const ObserveColumns = Mount.makeStream(
  "ObserveRelationColumns",
  {},
  (node: HTMLDivElement) =>
    Stream.callback<ReadonlyArray<number>>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const visible = new Set<number>();
          const observer = new IntersectionObserver(
            (entries) => {
              for (const entry of entries) {
                const column = Number(entry.target.getAttribute("data-profile-column"));
                if (entry.isIntersecting) {
                  visible.add(column);
                } else {
                  visible.delete(column);
                }
              }
              Queue.offerUnsafe(
                queue,
                [...visible].sort((a, b) => a - b),
              );
            },
            { threshold: 0.1 },
          );
          for (const card of node.querySelectorAll("[data-profile-column]")) {
            observer.observe(card);
          }
          return observer;
        }),
        (observer) => Effect.sync(() => observer.disconnect()),
      ),
    ),
);

/** Identifies the overview card to refocus when its detailed profile closes. */
export const OverviewTrigger = Html.ref("RelationOverviewTrigger", "button");

type Card = {
  name: string;
  type: string;
  profile: Relations.Profile | null;
  status: string;
};

/** Renders one compact column summary and its entry to the full filter controls. */
export function OverviewCard<M>(
  h: Html.H<M>,
  card: Card,
  column: number,
  selected: boolean,
  select: M,
) {
  const { name, type, profile, status } = card;
  const bars = profile?.bins?.length ? profile.bins : profile?.top.slice(0, 5);
  const maximum = Math.max(1, ...(bars?.map((bar) => bar.count) ?? []));
  const details = profile
    ? `${profile.nulls.toLocaleString()} null · ${profile.distinct.toLocaleString()} distinct`
    : status;
  const distribution = profile?.bins?.length
    ? `Range ${profile.min} to ${profile.max}`
    : profile?.top[0] &&
      `Most frequent value ${profile.top[0].value || "empty string"}`;
  return h.button
    .class("relation-overview-card")
    .ref(OverviewTrigger.at(column))
    .key(String(column))
    .attrs({
      type: "button",
      "data-profile-column": String(column),
      "aria-label": `Inspect ${name}`,
      "aria-description": [type, details, distribution].filter(Boolean).join(". "),
      "aria-pressed": selected ? "true" : "false",
    })
    .on("click", select)
    .children(
      h.strong.attr("title", name).children(name),
      h.small.attr("title", type).children(type || "Unspecified type"),
      bars &&
        bars.length > 0 &&
        h.span
          .class("relation-overview-bars")
          .attr("aria-hidden", "true")
          .children(
            bars.map((bar, index) =>
              h.i
                .key(String(index))
                .style({ height: `${(100 * bar.count) / maximum}%` }),
            ),
          ),
      h.span
        .class("relation-overview-detail")
        .attr("title", distribution)
        .children(details),
    );
}
