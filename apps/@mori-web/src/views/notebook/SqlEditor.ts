/** Edits SQL with keyboard commands and object completions from the database catalog. @module */
import { UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Button } from "@mori/design";
import { CodeTokens, codeHeight, editorSize, Language } from "@mori/design/Code";
import { sx } from "@mori/design/sx";
import { colors, radii, shadows, space, z } from "@mori/design/tokens.stylex";
import { Catalog } from "@mori/protocol/Sql";
import { SqlFrame } from "@mori/view/Snapshot";
import * as stylex from "@stylexjs/stylex";
import { Schema } from "effect";
import { selectedSql, suggestions, toggleComments } from "./sqlEditing.ts";

const styles = stylex.create({
  root: {
    position: "relative",
    minWidth: 0,
  },
  completions: {
    position: "absolute",
    zIndex: z.toolbar,
    left: 0,
    top: "calc(100% + 3px)",
    width: "min(24rem, 100%)",
    maxHeight: "13rem",
    overflow: "auto",
    margin: 0,
    padding: space.s1,
    listStyle: "none",
    backgroundColor: colors.surface,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.hairline,
    borderRadius: radii.xs,
    boxShadow: shadows.raised,
  },
  choice: {
    display: "flex",
    width: "100%",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space.s2,
    paddingBlock: space.s1,
    paddingInline: "7px",
    textAlign: "left",
    color: colors.ink,
    fontFamily: "inherit",
    fontSize: "inherit",
    lineHeight: "inherit",
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hoverWash,
    },
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: "transparent",
      ":hover": colors.hairline,
    },
    borderRadius: radii.xs,
    cursor: "pointer",
  },
  choiceSelected: {
    borderColor: colors.hairline,
    backgroundColor: colors.selectedWash,
  },
  detail: {
    color: colors.inkMuted,
    overflowWrap: "anywhere",
  },
  tools: {
    display: "flex",
    justifyContent: "flex-end",
  },
});

const Field = Html.ref("SqlEditor.field", "textarea");
const Events = UiSchema.TaggedEnum({
  Edited: { code: Schema.String },
  Ran: { selection: Schema.String },
  Cancelled: {},
  Escaped: {},
  ToggledLivePreview: {},
});
const Message = UiSchema.TaggedEnum({
  Typed: { code: Schema.String, caret: Schema.NullOr(Schema.Number) },
  Prompted: { caret: Schema.Number },
  Moved: { offset: Schema.Number },
  Accepted: { index: Schema.Number },
  Commented: { start: Schema.Number, end: Schema.Number },
  Ran: { selection: Schema.String },
  Cancelled: {},
  Escaped: {},
  ToggledLivePreview: {},
  Closed: {},
  RestoredCaret: {},
});

const Completion = Schema.Struct({
  caret: Schema.Number,
  explicit: Schema.Boolean,
  index: Schema.Number,
});

/** A controlled editor that emits source edits and requests to run or cancel SQL. */
export const SqlEditor = Html.component({
  name: "SqlEditor",
  props: Schema.Struct({
    id: Schema.String,
    label: Schema.String,
    code: Schema.String,
    language: Language,
    /** Where the SQL lies in the code. */
    sql: SqlFrame,
    catalog: Schema.optional(Catalog),
    bindings: Schema.Array(Schema.String),
    editable: Schema.Boolean,
    runnable: Schema.Boolean,
    selectable: Schema.Boolean,
    cancellable: Schema.Boolean,
    expanded: Schema.Boolean,
    livePreview: Schema.optional(Schema.Boolean),
  }),
  model: Schema.NullOr(Completion),
  message: Message,
  events: Events,
  restore: false,
}).make({
  init: () => null,
  update: ($, message) => {
    const { code, catalog, bindings } = $.props;
    const completion = $.model;
    const edit = (changed: { code: string; start: number; end: number }) =>
      $.set(null)
        .emit(Events.Edited({ code: changed.code }))
        .run(
          HtmlCommand.select(Field, () => Message.RestoredCaret(), {
            start: changed.start,
            end: changed.end,
          }),
        );

    return Message.match(message, {
      Typed: ({ code, caret }) =>
        $.set(caret === null ? null : { caret, explicit: false, index: 0 }).emit(
          Events.Edited({ code }),
        ),
      Prompted: ({ caret }) => $.set({ caret, explicit: true, index: 0 }),
      Moved: ({ offset }) => {
        if (completion === null) {
          return $.model;
        }
        const options = suggestions(
          code,
          $.props.sql,
          completion.caret,
          catalog,
          bindings,
          completion.explicit,
        );
        const size = options?.choices.length ?? 0;
        return size === 0
          ? $.model
          : $.set({ ...completion, index: (completion.index + offset + size) % size });
      },
      Accepted: ({ index }) => {
        if (completion === null || !$.props.editable) {
          return $.model;
        }
        const options = suggestions(
          code,
          $.props.sql,
          completion.caret,
          catalog,
          bindings,
          completion.explicit,
        );
        const text = options?.choices[index]?.text;
        if (!options || text === undefined) {
          return $.set(null);
        }
        const caret = options.from + text.length;
        return edit({
          code: code.slice(0, options.from) + text + code.slice(options.to),
          start: caret,
          end: caret,
        });
      },
      Commented: ({ start, end }) => {
        const changed = toggleComments(code, $.props.sql, start, end);
        return changed && $.props.editable ? edit(changed) : $.model;
      },
      Ran: ({ selection }) => $.set(null).emit(Events.Ran({ selection })),
      Cancelled: () => $.set(null).emit(Events.Cancelled()),
      Escaped: () => $.set(null).emit(Events.Escaped()),
      ToggledLivePreview: () => $.set(null).emit(Events.ToggledLivePreview()),
      Closed: () => $.set(null),
      RestoredCaret: () => $.model,
    });
  },
  view: (h, completion) => {
    const props = h.props;
    const { id, code, catalog, bindings, editable } = props;
    const options =
      completion === null
        ? undefined
        : suggestions(
            code,
            props.sql,
            completion.caret,
            catalog,
            bindings,
            completion.explicit,
          );
    const active = completion !== null && (options?.choices.length ?? 0) > 0;
    const list = `sql-completions-${id}`;
    return sx(h.div, stylex.attrs(styles.root)).children(
      h.div
        .class("md-code nb-code")
        .style(codeHeight(code))
        .children(
          h.div.class("md-code-stack").children(
            CodeTokens(h, {
              key: props.language,
              props: { code, language: props.language },
            }),
            h.textarea
              .ref(Field)
              .class("md-code-input")
              .attrs({
                ...editorSize(code),
                wrap: "off",
                spellcheck: "false",
                autocomplete: "off",
                autocapitalize: "off",
                autocorrect: "off",
                "aria-label": `Code of ${props.label}`,
                "aria-keyshortcuts":
                  "Control+Enter Meta+Enter Shift+Enter Control+Space Control+/ Meta+/ Control+. Meta+." +
                  (props.livePreview === undefined
                    ? ""
                    : " Control+Shift+. Meta+Shift+."),
                "aria-autocomplete": editable ? "list" : undefined,
                "aria-controls": active ? list : undefined,
                "aria-activedescendant": active
                  ? `${list}-${completion.index}`
                  : undefined,
                readonly: editable ? undefined : "",
              })
              .value(code)
              .on("input", ({ value, selectionStart, composing }) =>
                Message.Typed({
                  code: value,
                  caret: composing ? null : selectionStart,
                }),
              )
              .on("blur", Message.Closed())
              .on("pointerdown", Message.Closed())
              .on(
                "keydown",
                ({
                  key,
                  ctrl,
                  meta,
                  shift,
                  alt,
                  composing,
                  selectionStart,
                  selectionEnd,
                }) => {
                  if (composing) {
                    return undefined;
                  }
                  const mod = ctrl || meta;
                  const start = selectionStart ?? 0;
                  const end = selectionEnd ?? start;
                  if (props.runnable && key === "Enter" && (mod || shift)) {
                    if (mod && !shift && props.selectable && start !== end) {
                      const selection = selectedSql(code, props.sql, start, end);
                      return selection ? Message.Ran({ selection }) : Message.Closed();
                    }
                    return Message.Ran({ selection: "" });
                  }
                  if (
                    props.livePreview !== undefined &&
                    mod &&
                    shift &&
                    !alt &&
                    (key === ">" || key === ".")
                  ) {
                    return Message.ToggledLivePreview();
                  }
                  if (mod && !shift && key === ".") {
                    if (props.cancellable) {
                      return Message.Cancelled();
                    }
                    if (props.livePreview === true) {
                      return Message.ToggledLivePreview();
                    }
                  }
                  if (editable && ctrl && key === " ") {
                    return Message.Prompted({ caret: start });
                  }
                  if (editable && mod && key === "/") {
                    return Message.Commented({ start, end });
                  }
                  if (active && !mod && !alt && !shift) {
                    if (key === "ArrowDown" || key === "ArrowUp") {
                      return Message.Moved({ offset: key === "ArrowDown" ? 1 : -1 });
                    }
                    if (key === "Tab" || key === "Enter") {
                      return Message.Accepted({ index: completion.index });
                    }
                    if (
                      key === "Escape" ||
                      key === "ArrowLeft" ||
                      key === "ArrowRight" ||
                      key === "Home" ||
                      key === "End"
                    ) {
                      return key === "Escape" ? Message.Closed() : undefined;
                    }
                  }
                  return key === "Escape"
                    ? props.cancellable && !props.expanded
                      ? Message.Cancelled()
                      : Message.Escaped()
                    : undefined;
                },
                { preventDefault: true },
              )
              .on("keyup", ({ key }) =>
                [
                  "ArrowLeft",
                  "ArrowRight",
                  "Home",
                  "End",
                  "PageUp",
                  "PageDown",
                ].includes(key)
                  ? Message.Closed()
                  : undefined,
              ),
          ),
        ),
      active &&
        sx(h.ul, stylex.attrs(styles.completions))
          .id(list)
          .attrs({ role: "listbox", "aria-label": "SQL completions" })
          .children(
            options?.choices.map((item, index) =>
              h.li
                .key(item.text)
                .attrs({ role: "presentation" })
                .children(
                  sx(
                    h.button,
                    stylex.attrs(
                      styles.choice,
                      completion.index === index && styles.choiceSelected,
                    ),
                  )
                    .id(`${list}-${index}`)
                    .attrs({
                      type: "button",
                      role: "option",
                      tabindex: "-1",
                      "aria-selected": completion.index === index ? "true" : "false",
                    })
                    .on("mousedown", Message.RestoredCaret(), { preventDefault: true })
                    .on("click", Message.Accepted({ index }))
                    .children(
                      h.code.children(item.label),
                      sx(h.small, stylex.attrs(styles.detail)).children(item.detail),
                    ),
                ),
            ),
          ),
      props.livePreview !== undefined &&
        sx(h.div, stylex.attrs(styles.tools)).children(
          Button(h, { variant: "quiet", size: "sm" })
            .attrs({
              "aria-pressed": props.livePreview ? "true" : "false",
              title: "Preview a read-only SQL query (Ctrl/Cmd+Shift+Period)",
            })
            .on("click", Message.ToggledLivePreview())
            .children("Live preview"),
        ),
    );
  },
});
