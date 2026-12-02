/** A column's resize handle on the trailing edge of its header. @module */
import { Mount } from "@effect/ui";
import { Effect, Queue, Stream } from "effect";

/** A drag to a width in `ch`, or a double-click asking the column to fit its values. */
export type Resize =
  | { readonly kind: "width"; readonly width: number }
  | { readonly kind: "fit" };

// The handle sits inside the header's cell, whose name button sorts on a click.
const keep = (event: MouseEvent) => event.stopPropagation();

/** Reports drags on the handle as widths in `ch`, measured against the header's font. */
export const ResizeColumn = Mount.makeStream(
  "ResizeRelationColumn",
  {},
  (node: HTMLElement) =>
    Stream.callback<Resize>((queue) => {
      const fit = (event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        Queue.offerUnsafe(queue, { kind: "fit" });
      };
      return Effect.acquireRelease(
        Effect.sync(() => {
          const head = node.closest("th");
          let drag:
            | { x: number; width: number; ch: number; pointer: number }
            | undefined;
          let frame = 0;
          let pending = 0;
          const measure = () => {
            const probe = node.ownerDocument.createElement("span");
            probe.style.cssText =
              "position:absolute;visibility:hidden;width:10ch;font-weight:400";
            head?.append(probe);
            const ch = probe.getBoundingClientRect().width / 10;
            probe.remove();
            return ch || 7;
          };
          const down = (event: PointerEvent) => {
            if (event.button !== 0 || head === null) {
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            node.setPointerCapture(event.pointerId);
            drag = {
              x: event.clientX,
              width: head.getBoundingClientRect().width,
              ch: measure(),
              pointer: event.pointerId,
            };
            node.toggleAttribute("data-dragging", true);
          };
          const move = (event: PointerEvent) => {
            if (drag?.pointer !== event.pointerId) {
              return;
            }
            const { x, width, ch } = drag;
            // The column's `col` is two `ch` wider than its content width.
            pending = (width + event.clientX - x) / ch - 2;
            if (frame === 0) {
              frame = requestAnimationFrame(() => {
                frame = 0;
                Queue.offerUnsafe(queue, { kind: "width", width: pending });
              });
            }
          };
          const up = (event: PointerEvent) => {
            if (drag?.pointer === event.pointerId) {
              drag = undefined;
              node.toggleAttribute("data-dragging", false);
            }
          };
          node.addEventListener("pointerdown", down);
          node.addEventListener("pointermove", move);
          node.addEventListener("pointerup", up);
          node.addEventListener("pointercancel", up);
          node.addEventListener("click", keep);
          node.addEventListener("dblclick", fit);
          return () => {
            cancelAnimationFrame(frame);
            node.removeEventListener("pointerdown", down);
            node.removeEventListener("pointermove", move);
            node.removeEventListener("pointerup", up);
            node.removeEventListener("pointercancel", up);
            node.removeEventListener("click", keep);
            node.removeEventListener("dblclick", fit);
          };
        }),
        (release) => Effect.sync(release),
      );
    }),
);
