/**
 * Code someone typed that is in no cell: what a tab left when it closed, and everything
 * unsent of a notebook that is gone.
 *
 * In an open notebook each piece goes back into its cell with one click. It shows nothing
 * when there is none.
 *
 * @module
 */
import { Command, Component, UiSchema } from "effect/ui";
import { ToastProvider } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import { Button, Icon } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import * as Table from "@mori/view/Table";
import { Effect, Schema } from "effect";
import { notice } from "../../components/Notice.ts";
import * as Drafts from "./Drafts.ts";

const KeptDraftsMessage = UiSchema.TaggedEnum({
  /** The page of a notebook that is gone shows. */
  OpenedPlace: {},
  ClickedCopy: { label: Schema.String, code: Schema.String },
  ClickedRestore: { offer: Schema.String },
  ClickedDiscard: { offer: Schema.String },
  SucceededCopy: { label: Schema.String },
  FailedCopy: { message: Schema.String },
});

const LookForOffers = Command.make("LookForOffers", { args: {} }, () =>
  Effect.succeed(KeptDraftsMessage.OpenedPlace()),
);

/** Lists the code typed for the notebook at `address` that is in none of its cells. */
export const KeptDrafts = Html.component({
  name: "KeptDrafts",
  props: Schema.Struct({
    address: Drafts.Address,
    /** The notebook and its cells while it is open, or undefined once it is gone. */
    open: Schema.optional(
      Schema.Struct({ target: Notebook.Target, cells: Schema.Array(Drafts.Seen) }),
    ),
  }),
  model: Schema.Null,
  message: KeptDraftsMessage,
  reads: { drafts: Drafts.Drafts },
})
  .make({
    // An open notebook takes the drafts of closed tabs over once its cells are here.
    init: ($) =>
      $.props.open === undefined ? $.set(null).run(LookForOffers.make({})) : null,
    update: {
      ClickedCopy: ($, { label, code }) =>
        $.run(
          Table.Copy.make({ value: code }).pipe(
            Command.match({
              onSuccess: () => KeptDraftsMessage.SucceededCopy({ label }),
              onFailure: ({ message }) => KeptDraftsMessage.FailedCopy({ message }),
            }),
          ),
        ),
      OpenedPlace: ($) =>
        $.send(
          Drafts.Drafts,
          Drafts.DraftsMessage.LookedForOffers({ address: $.props.address }),
        ),
      ClickedRestore: ($, { offer }) =>
        $.props.open === undefined
          ? $.model
          : $.send(
              Drafts.Drafts,
              Drafts.DraftsMessage.RestoredOffer({ ...$.props.open, offer }),
            ),
      ClickedDiscard: ($, { offer }) =>
        $.send(Drafts.Drafts, Drafts.DraftsMessage.DiscardedOffer({ offer })),
      SucceededCopy: ($, { label }) =>
        $.send(
          ToastProvider,
          notice({ id: "draft-copied", title: `Copied the code of ${label}` }),
        ),
      FailedCopy: ($, { message }) =>
        $.send(
          ToastProvider,
          notice({
            id: "draft-copy-failed",
            title: "Couldn't copy the code",
            description: message,
            type: "error",
          }),
        ),
    },
    view: (h) => {
      const { address, open } = h.props;
      const shared = h.reads.drafts;
      // Code a tab sent as it closed can reach the document after all.
      const landed = new Set(open?.cells.map(({ code }) => code));
      const offers = Drafts.offersAt(shared, address).filter(
        ({ draft }) => !landed.has(draft.code),
      );
      const own = open === undefined ? [...Drafts.at(shared, address)] : [];
      const item = (key: string, { label, code }: Drafts.Draft, offer?: string) => {
        const found = offers.find(({ id }) => id === offer);
        const room =
          open !== undefined &&
          found !== undefined &&
          Drafts.hasRoom(shared, open.target, found, open.cells);

        return h.article
          .key(key)
          .class("kept-draft")
          .attr("aria-label", label)
          .children(
            h.header.class("kept-draft-head").children(
              h.span.class("md-mono").children(label),
              h.span.class("kept-draft-actions").children(
                room &&
                  Button(h, { variant: "secondary", size: "sm" })
                    .attr("aria-label", `Put the code of ${label} back`)
                    .on("click", KeptDraftsMessage.ClickedRestore({ offer: found.id }))
                    .children("Put it back"),
                Button(h, { variant: "quiet", size: "sm" })
                  .attr("aria-label", `Copy the code of ${label}`)
                  .on("click", KeptDraftsMessage.ClickedCopy({ label, code }))
                  .children(Icon(h, "copy", 14), "Copy"),
                found !== undefined &&
                  Button(h, { variant: "quiet", size: "sm" })
                    .attr("aria-label", `Discard the code of ${label}`)
                    .on("click", KeptDraftsMessage.ClickedDiscard({ offer: found.id }))
                    .children(Icon(h, "trash", 14), "Discard"),
              ),
            ),
            h.pre.class("md-code kept-draft-code").children(code),
          );
      };

      return offers.length === 0 && own.length === 0
        ? h.div.attr("hidden", "")
        : h.section
            .class("kept-drafts")
            .attr("aria-label", "Code you have not sent")
            .children(
              h.p
                .class("md-caption")
                .children(
                  open === undefined
                    ? "You typed this code and it never reached the document."
                    : "You typed this code in a tab that closed, and it never reached the document.",
                ),
              own.map(([cell, draft]) => item(cell, draft)),
              offers.map(({ id, draft }) => item(id, draft, id)),
            );
    },
  })
  .pipe(Component.provide(Table.Copy.layer));
