/** A column's distribution as bars that filter the rows they count. @module */
import { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import type * as Relations from "@mori/protocol/Relations";
import { Effect, Queue, Stream } from "effect";
import { applied } from "./filters.ts";
import type { Kind } from "./format.ts";
import { count, dayOf, labelled, numeric, summaryValue } from "./format.ts";

const columnOf = (cell: Element) => Number(cell.getAttribute("data-profile-column"));

const isElement = (node: Node): node is Element => node.nodeType === node.ELEMENT_NODE;

/** Whether `node` is a column's header, and not the gap for columns that are not drawn. */
const isProfiled = (node: Node): node is Element =>
  isElement(node) && node.hasAttribute("data-profile-column");

/** Reports the columns whose header cells are on screen, so only they load summaries. */
export const ObserveColumns = Mount.makeStream(
  "ObserveRelationColumns",
  {},
  (node: HTMLElement) =>
    Stream.callback<ReadonlyArray<number>>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const visible = new Set<number>();
          const observer = new IntersectionObserver(
            (entries) => {
              for (const entry of entries) {
                const column = columnOf(entry.target);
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
          for (const cell of node.querySelectorAll("[data-profile-column]")) {
            observer.observe(cell);
          }
          // A wide table draws the headers in view, so they come and go.
          const drawn = new MutationObserver((records) => {
            for (const { addedNodes, removedNodes } of records) {
              for (const added of addedNodes) {
                if (isProfiled(added)) {
                  observer.observe(added);
                }
              }
              for (const removed of removedNodes) {
                if (isProfiled(removed)) {
                  observer.unobserve(removed);
                  visible.delete(columnOf(removed));
                }
              }
            }
          });
          drawn.observe(node, { childList: true });
          return () => {
            observer.disconnect();
            drawn.disconnect();
          };
        }),
        (stop) => Effect.sync(stop),
      ),
    ),
);

type Bar = {
  readonly key: string;
  readonly label: string;
  readonly count: number;
  readonly filters: ReadonlyArray<Relations.Filter>;
};

const unique = (profile: Relations.Profile) =>
  profile.distinct > 1 && profile.distinct === profile.total - profile.nulls;

/** The bars of a profile: its numeric bins, or else its most frequent values. */
export function bars(
  profile: Relations.Profile,
  column: number,
  kind: Kind,
  name: string,
  limit: number,
): ReadonlyArray<Bar> {
  const bins = profile.bins ?? [];
  if (bins.length > 0) {
    return bins.map(({ low, high, count: frequency }, index) => {
      const last = index === bins.length - 1;
      return {
        key: String(index),
        label: `${summaryValue(low, kind, name)} – ${summaryValue(high, kind, name)}`,
        count: frequency,
        filters: [
          { column, op: "gte", value: low },
          { column, op: last ? "lte" : "lt", value: high },
        ],
      };
    });
  }
  // Text values that each occur once, such as emails, draw no bars: they would all be equal.
  if (kind === "text" && unique(profile)) {
    return [];
  }
  return profile.top.slice(0, limit).map(({ value, count: frequency }) => ({
    key: value,
    label: value === "" ? '""' : summaryValue(value, kind, name),
    count: frequency,
    filters: [{ column, op: "eq", value }],
  }));
}

const compact = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

/** A bound of a header's range, short enough for a narrow column. */
function bound(value: string, kind: Kind, name: string) {
  const number = Number(value);
  if (
    numeric(kind) &&
    !(kind === "integer" && labelled(name)) &&
    Number.isFinite(number) &&
    Math.abs(number) >= 10_000
  ) {
    return compact.format(number);
  }
  return kind === "time" ? (dayOf(value) ?? value) : summaryValue(value, kind, name);
}

const months = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const day = (date: string) =>
  `${months[Number(date.slice(5, 7)) - 1]} ${Number(date.slice(8, 10))}`;

/** A date range short enough for a date column: `Apr 1 – Jun 30` within a year, else `2023 – 2025`. */
function dates(min: string, max: string) {
  const [low, high] = [dayOf(min), dayOf(max)];
  if (low === undefined || high === undefined) {
    return min === max ? min : `${min} – ${max}`;
  }
  if (low === high) {
    return low;
  }
  if (low.slice(0, 4) !== high.slice(0, 4)) {
    return `${low.slice(0, 4)} – ${high.slice(0, 4)}`;
  }
  return low.slice(0, 7) === high.slice(0, 7)
    ? `${day(low)} – ${Number(high.slice(8, 10))}`
    : `${day(low)} – ${day(high)}`;
}

/** The muted line under a header's bars: the range, the distinct count, the nulls. */
export function caption(profile: Relations.Profile, kind: Kind, name: string) {
  const { min, max } = profile;
  if (profile.total === 0) {
    return "";
  }
  const range =
    min === null ||
    max === null ||
    !(numeric(kind) || kind === "date" || kind === "time")
      ? kind === "text" && unique(profile)
        ? `${count(profile.distinct)} unique`
        : `${count(profile.distinct)} ${profile.distinct === 1 ? "value" : "values"}`
      : kind === "date" || kind === "time"
        ? dates(min, max)
        : min === max
          ? bound(min, kind, name)
          : `${bound(min, kind, name)} – ${bound(max, kind, name)}`;
  const share = profile.total === 0 ? 0 : profile.nulls / profile.total;
  // Rounding never says that all or none of the values are null when some are.
  const percent =
    share < 0.01 ? "<1" : share > 0.99 && share < 1 ? ">99" : Math.round(share * 100);
  return share === 0 ? range : `${range} · ${percent}% null`;
}

/**
 * Bars that each filter the rows they count. Hovering one shows its value and
 * count in place of `rest`, the caption, without a message reaching the Model.
 */
export const Bars = <M>(
  h: Html.H<M>,
  options: {
    readonly name: string;
    readonly bars: ReadonlyArray<Bar>;
    readonly filters: ReadonlyArray<Relations.Filter>;
    /** The caption, or the minimum and maximum drawn at either end of the axis. */
    readonly rest: string | readonly [string, string];
    readonly pick: (filters: ReadonlyArray<Relations.Filter>) => M;
    /**
     * Whether the bars take focus. Bars that don't also leave the accessibility tree,
     * as in a header, where the column panel offers the same filters.
     */
    readonly focusable: boolean;
  },
) => {
  const { name, filters, rest, pick, focusable } = options;
  const maximum = Math.max(1, ...options.bars.map((bar) => bar.count));
  const active = options.bars.some((bar) => applied(filters, bar.filters));
  return h.div
    .class("relation-bars")
    .attrs({
      role: "group",
      "aria-hidden": focusable ? undefined : "true",
      "aria-label": `Distribution of ${name}`,
      "aria-description": typeof rest === "string" ? rest : rest.join(" – "),
      "data-active": active ? "" : undefined,
    })
    .children(
      h.div.class("relation-bars-plot").children(
        options.bars.map((bar) => {
          const on = applied(filters, bar.filters);
          const label = `${bar.label}, ${count(bar.count)} ${bar.count === 1 ? "row" : "rows"}`;
          return h.button
            .key(bar.key)
            .attrs({
              type: "button",
              tabindex: focusable ? undefined : "-1",
              "aria-label": `${on ? "Remove filter" : "Filter"} ${name}: ${label}`,
              "aria-pressed": on ? "true" : "false",
              "data-on": on ? "" : undefined,
            })
            .disabled(bar.count === 0 || bar.label.length > 4096)
            .on("click", pick(bar.filters))
            .children(
              h.i.style({
                height: `${Math.max(bar.count === 0 ? 0 : 6, (100 * bar.count) / maximum)}%`,
              }),
              h.span
                .class("relation-bars-tip")
                .attr("aria-hidden", "true")
                .children(
                  h.span.children(bar.label),
                  h.span.children(count(bar.count)),
                ),
            );
        }),
      ),
      typeof rest === "string"
        ? h.span.class("relation-bars-caption").attr("title", rest).children(rest)
        : h.span
            .class("relation-bars-caption relation-bars-axis")
            .children(h.span.children(rest[0]), h.span.children(rest[1])),
    );
};
