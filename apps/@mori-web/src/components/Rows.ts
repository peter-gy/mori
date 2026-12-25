/**
 * A list that mounts the rows near the screen.
 *
 * @module
 */
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { VirtualList, VirtualListScrollTarget } from "effect/ui/kit";

/** A list this long mounts whole, since windowing it would cost more than its rows. */
const whole = 40;

/**
 * Draws one row for each of `keys`. A long list mounts only the rows near the visible
 * part of the pane that scrolls it, and tells assistive technology how long it is.
 *
 * `size` is a row's usual height in pixels, which holds the place of the rows left out
 * until they are measured.
 */
export const Rows = <M>(
  h: Html.H<M>,
  options: {
    /** Names the list among the lists of the same component. */
    readonly key: string;
    readonly keys: ReadonlyArray<string>;
    readonly size: number;
    /** Whether the order of the rows means something. */
    readonly ordered?: boolean;
    readonly class: string;
    readonly label?: string | undefined;
    /** The row to bring back into view, by its key. Another `id` asks for it again. */
    readonly reveal?: { readonly key: string; readonly id: number } | null;
    readonly row: (index: number) => View.Input<M>;
  },
) => {
  const { key, keys, size, row, reveal = null } = options;
  const attrs = { class: options.class, "aria-label": options.label };

  if (keys.length <= whole) {
    const items = keys.map((id, index) => h.li.key(id).children(row(index)));
    return options.ordered === true
      ? h.ol.attrs(attrs).children(items)
      : h.ul.attrs(attrs).children(items);
  }
  return VirtualList(h, {
    key,
    props: {
      keys,
      itemSize: size,
      initialCount: 12,
      overscan: 6,
      scrollContainer: "nearest",
      ...(reveal !== null &&
        keys.includes(reveal.key) && {
          scrollTo: {
            target: VirtualListScrollTarget.Key({ key: reveal.key }),
            align: "nearest" as const,
            id: reveal.id,
          },
        }),
    },
    view: (rows) => {
      const items = rows.items.map((index) =>
        rows
          .item({ element: h.li.key(keys[index] ?? String(index)), index })
          .children(row(index)),
      );
      return options.ordered === true
        ? rows.list(h.ol.attrs(attrs)).children(items)
        : rows.list(h.ul.attrs(attrs)).children(items);
    },
  });
};
