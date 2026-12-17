/**
 * Ergonomic bridge between StyleX's `stylex.attrs(...)` and `effect/ui/html` builders.
 *
 * Unlike raw `.attrs(stylex.attrs(...))`, {@link sx} appends StyleX class names
 * additively via `.class(...)` and merges any StyleX dynamic inline `style` string
 * onto existing inline styles so `effect/ui/kit` part positioning (`Popover`,
 * `Tooltip`, `Dialog`, `ToastProvider`) is never clobbered.
 *
 * Works with both container (`Html.Element`) and void (`Html.VoidElement`) builders.
 * Always call `stylex.attrs(...)` directly at the call site so the StyleX compiler
 * folds static style combinations at build time:
 *
 * @example
 * ```ts
 * import * as stylex from "@stylexjs/stylex";
 * import { sx } from "@mori/design/sx";
 *
 * sx(h.div, stylex.attrs(styles.card, active && styles.active)).children("Ready");
 * ```
 *
 * @module
 */
import type { Html } from "effect/ui/html";

/** The DOM attributes returned by `stylex.attrs(...)`. */
export type StyleXAttrs = {
  readonly class?: string | undefined;
  readonly style?: string | undefined;
  readonly "data-style-src"?: string | undefined;
};

/**
 * Applies compiled `stylex.attrs(...)` to an `effect/ui/html` element or void-element
 * builder without overwriting existing classes or inline styles.
 */
export function sx<Msg, R, Events, Node, Tag extends string>(
  element: Html.Element<Msg, R, Events, Node, Tag>,
  attrs: StyleXAttrs,
): Html.Element<Msg, R, Events, Node, Tag>;
export function sx<Msg, R, Events, Node, Tag extends string>(
  element: Html.VoidElement<Msg, R, Events, Node, Tag>,
  attrs: StyleXAttrs,
): Html.VoidElement<Msg, R, Events, Node, Tag>;
export function sx<Msg, R, Events, Node, Tag extends string>(
  element:
    | Html.Element<Msg, R, Events, Node, Tag>
    | Html.VoidElement<Msg, R, Events, Node, Tag>,
  attrs: StyleXAttrs,
):
  | Html.Element<Msg, R, Events, Node, Tag>
  | Html.VoidElement<Msg, R, Events, Node, Tag> {
  let next = element;
  if (attrs.class !== undefined && attrs.class !== "") {
    next = next.class(attrs.class);
  }
  if (attrs["data-style-src"] !== undefined) {
    next = next.attr("data-style-src", attrs["data-style-src"]);
  }
  if (attrs.style !== undefined && attrs.style !== "") {
    const added = attrs.style;
    next = next.forward((node) => {
      const existing = node.elementAttrs.style;
      const merged =
        existing === undefined || existing === ""
          ? added
          : `${existing.replace(/;\s*$/, "")};${added}`;
      return node.attr("style", merged);
    });
  }
  return next;
}
