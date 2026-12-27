/**
 * Shows the numbers and charts of an output, and lets a person move them.
 *
 * A number moves with a drag or the arrow keys, and a press opens it for typing. A point
 * of a chart moves up and down. `Moving.ts` decides what the host is asked and what the
 * input takes. The input changes through `Sent.ts`, as its own control changes it, so both
 * show the same value and someone else's change is never replaced.
 *
 * @module
 */
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Icon } from "@mori/design";
import * as Plot from "@mori/design/Plot";
import * as Quantity from "@mori/protocol/Quantity";
import * as Results from "@mori/protocol/Results";
import * as Media from "@mori/render/Media";
import * as Parts from "@mori/render/Parts";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as Solve from "@mori/view/Solve";
import { Schema } from "effect";
import * as Sent from "../notebook/Sent.ts";
import * as FollowResult from "./FollowResult.ts";
import * as Moving from "./Moving.ts";
import "./mover.css";

const Spot = Schema.Struct({ series: Schema.Number, point: Schema.Number });

const Message = UiSchema.TaggedEnum({
  Moved: { place: Results.Place, target: Schema.Finite },
  Released: {},
  Escaped: {},
  /** Someone wants to type the number at `part`. */
  Opened: { part: Schema.Number, text: Schema.String },
  Typed: { text: Schema.String },
  Submitted: {},
  Closed: {},
  /** Someone points at a point of the chart at `part`. */
  Spotted: { part: Schema.Number, spot: Spot },
  /** Someone chose the input that moves. */
  Chose: { input: Schema.String },
  Answered: { question: Schema.Number, solved: Results.Solved },
  Failed: { question: Schema.Number, error: Notebook.OperationFailed },
  /** The notebook or the input moved on. */
  Followed: {},
});

/** A gesture under way. */
const Gesture = Schema.Struct({
  place: Results.Place,
  input: Schema.String,
  /** The input's revision as the gesture began, which every change of it names. */
  seen: Schema.Struct({ name: Schema.String, version: Schema.Number }),
  /**
   * Whether nothing waits for the next answer, as after someone typed a number. The host
   * may then take longer, and the answer is told in words also when it is close.
   */
  final: Schema.Boolean,
  /** What a pixel of the chart is worth, or null for a number. */
  within: Schema.NullOr(Schema.Number),
  /**
   * Whether someone else moved the input meanwhile. The rest of the gesture then does
   * nothing, until the hand lets go.
   */
  broken: Schema.Boolean,
  state: Schema.Struct({
    start: Schema.Number,
    target: Schema.NullOr(Schema.Number),
    last: Schema.NullOr(Schema.Number),
    short: Schema.Boolean,
    asked: Schema.NullOr(Schema.Number),
    value: Schema.NullOr(Schema.Number),
    moved: Schema.Boolean,
    released: Schema.Boolean,
  }),
});

const Mover = Html.component({
  name: "ResultMover",
  props: Schema.Struct({
    target: Notebook.Target,
    cell: Schema.String,
    etag: Schema.String,
    results: Results.Results,
    /** The inputs that lead to the results. */
    bindings: Schema.Array(Snapshot.Binding),
    /** Whether the page shows the notebook as it is now. */
    ready: Schema.Boolean,
    /** Whether a run is queued or active, which the next value waits for. */
    /** The requests whose run is not over, by key. */
    awaited: Schema.Array(Schema.String),
  }),
  model: Schema.Struct({
    gesture: Schema.NullOr(Gesture),
    /** Names the questions this output asked. */
    questions: Schema.Number,
    /** The input someone chose. */
    input: Schema.NullOr(Schema.String),
    /** The number that is typed, and its text. */
    draft: Schema.NullOr(Schema.Struct({ part: Schema.Number, text: Schema.String })),
    /** What to tell about the result at `part`. */
    note: Schema.NullOr(Schema.Struct({ part: Schema.Number, text: Schema.String })),
    /** The point that each chart's handle stands on, by part. */
    spots: Schema.ReadonlyMap(Schema.Number, Spot),
    /** What the y axis of each chart showed as the gesture began, by part. */
    axes: Schema.ReadonlyMap(
      Schema.Number,
      Schema.Tuple([Schema.Number, Schema.Number]),
    ),
  }),
  message: Message,
  restore: false,
  reads: { sent: { provider: Sent.Sent, onChange: () => Message.Followed() } },
});

type Props = typeof Mover.props.Type;

const placeOf = ({ runtime_id, id }: Snapshot.Binding): Sent.Place => ({
  _tag: "Binding",
  runtime: runtime_id,
  id,
});

const nameOf = ({ label, id }: Snapshot.Binding) => label ?? id;

/** What to tell of an answer about the input `label`, or null for nothing. */
const saidOf = (
  solved: Results.Solved,
  label: string,
  final: boolean,
): string | null => {
  switch (solved.kind) {
    case "found":
      return null;
    case "closest":
      // On the way a hand passes many results that an input can only come close to.
      return final ? Results.say(solved, label) : null;
    case "most":
    case "least":
    case "unrelated":
      return Results.say(solved, label);
    case "refused":
      // The run of the value before comes first, and the place is asked for once more.
      return solved.reason === "outdated" && !final ? null : solved.message;
    case "stopped":
      return final ? "Something else ran first. Try again" : null;
  }
};

/** The input that moves: the one someone chose, or moved last, or the first. */
const inputOf = (
  { target, bindings }: Props,
  work: Sent.Work,
  chosen: string | null,
): Snapshot.Binding | undefined => {
  const since = (binding: Snapshot.Binding) =>
    Sent.at(work, target, placeOf(binding))?.since ?? 0;

  return (
    bindings.find(({ id }) => id === chosen) ??
    bindings.reduce<Snapshot.Binding | undefined>(
      (last, binding) =>
        last === undefined || since(binding) > since(last) ? binding : last,
      undefined,
    )
  );
};

/** The input as the page knows it, and whether it follows the last change. */
const stateOf = (
  work: Sent.Work,
  { target, awaited }: Pick<Props, "target" | "awaited">,
  shown: Snapshot.Binding,
) => {
  const entry = Sent.at(work, target, placeOf(shown));
  const taken = entry?.binding ?? null;
  const binding = taken !== null && taken.revision > shown.revision ? taken : shown;

  return {
    binding,
    refused: entry?.refused ?? null,
    settled:
      entry === undefined ||
      (entry.writes.sending === null &&
        (entry.writes.taken?.revision.version ?? 0) <= shown.revision &&
        !awaited.includes(entry.key)),
  };
};

/** The last point of the first series that has one, where a chart's handle starts. */
const lastSpot = ({ series }: Results.Chart) => {
  for (const [at, { values }] of series.entries()) {
    const point = values.findLastIndex((value) => value !== null);

    if (point !== -1) {
      return { series: at, point };
    }
  }

  return null;
};

export const ResultMover = Mover.make({
  init: () => ({
    gesture: null,
    questions: 0,
    input: null,
    draft: null,
    note: null,
    spots: new Map(),
    axes: new Map(),
  }),
  onPropsChange: () => Message.Followed(),
  update: ($, message) => {
    const { props, model } = $;
    const { target, cell, etag, results, bindings, ready } = props;
    type Held = NonNullable<typeof model.gesture>;

    const commit = (held: Held, value: number) => {
      const binding = bindings.find(({ id }) => id === held.input);

      return binding === undefined
        ? []
        : [
            Sent.SentMessage.ChangedValue({
              target,
              place: placeOf(binding),
              label: nameOf(binding),
              value,
              whole: null,
              seen: held.seen,
              run: false,
              save: false,
            }),
          ];
    };
    /** Takes the gesture's next step, with what else changes in the model. */
    const go = (held: Held, changes: Partial<typeof model> = {}) => {
      if (held.broken) {
        return $.evolve({ gesture: held.state.released ? null : held });
      }
      const binding = bindings.find(({ id }) => id === held.input);
      const now = binding && stateOf($.reads.sent, props, binding);

      // The runtime ended, or someone else moved the input. Their value stays.
      if (now === undefined || (held.state.moved && now.refused !== null)) {
        return $.evolve({
          ...changes,
          gesture: held.state.released ? null : { ...held, broken: true },
          axes: new Map(),
          note: {
            part: held.place.part,
            text:
              binding === undefined
                ? "The runtime ended"
                : `Someone else changed ${nameOf(binding)}`,
          },
        });
      }
      const question = model.questions + 1;
      const follows = ready && now.settled;
      const { state } = held;
      const step = Moving.next(
        // The notebook has nothing to follow when the input holds the value already.
        follows && state.value === now.binding.value
          ? { ...state, value: null }
          : state,
        question,
        follows,
      );
      const [value, ask] = [step.commit, step.ask];
      const final = held.final || ask?.again === true;
      const done = Moving.isDone(step.state) && value === null && now.settled;
      const sent = value === null ? [] : commit(held, value);
      const evolved = $.evolve({
        ...changes,
        gesture: done ? null : { ...held, final, state: step.state },
        ...(done && { axes: new Map() }),
        ...(ask !== null && { questions: question }),
      });
      const asked =
        ask === null
          ? evolved
          : evolved.run(
              Solve.Solve.make({
                target,
                question: {
                  cell_id: cell,
                  etag,
                  place: held.place,
                  target: ask.target,
                  ...(held.within !== null && { within: held.within }),
                  // Who typed a number or let go can wait longer than a hand that moves.
                  ...(final && { time_ms: 1000 }),
                  input: held.input,
                },
              }).pipe(
                Command.match({
                  onSuccess: (solved) => Message.Answered({ question, solved }),
                  onFailure: (error) => Message.Failed({ question, error }),
                }),
              ),
            );
      const [change] = sent;

      return change === undefined ? asked : asked.send(Sent.Sent, change);
    };
    /** The gesture at `place` that the hand still holds. */
    const holding = (place: Results.Place): Held | null =>
      model.gesture?.state.released === false && model.gesture.place.part === place.part
        ? model.gesture
        : null;
    /** What half a pixel of the drawing is worth, for a place in a chart. */
    const pixelOf = ({ part: at, point }: Results.Place) => {
      const part = results.parts[at];

      if (part?.kind !== "chart" || point === undefined) {
        return null;
      }
      const { low, high, top, bottom } = Plot.chart(part, model.axes.get(at)).axis;

      return (high - low) / (bottom - top) / 2;
    };
    /** A new gesture at `place` that starts from the input as it is. */
    const begin = (place: Results.Place, final: boolean): Held | null => {
      const binding = inputOf(props, $.reads.sent, model.input);

      if (binding === undefined || !ready) {
        return null;
      }
      const { binding: now } = stateOf($.reads.sent, props, binding);

      return typeof now.value !== "number"
        ? null
        : {
            place,
            input: now.id,
            seen: { name: String(now.revision), version: now.revision },
            final,
            within: pixelOf(place),
            broken: false,
            state: Moving.begin(now.value),
          };
    };
    /** The axes of all charts, which hold still while a hand moves something. */
    const axes = () =>
      new Map(
        results.parts.flatMap((part, at) => {
          if (part.kind !== "chart") {
            return [];
          }
          return [[at, Plot.chart(part).axis.extent] as const];
        }),
      );

    return Message.match(message, {
      Moved: ({ place, target: to }) => {
        const going = holding(place);
        const held = going ?? begin(place, false);

        return held === null
          ? model
          : go(
              { ...held, state: Moving.aim(held.state, to) },
              {
                draft: null,
                note: going === null ? null : model.note,
                axes: going === null && place.point !== undefined ? axes() : model.axes,
              },
            );
      },
      Released: () =>
        model.gesture === null
          ? model
          : go({ ...model.gesture, state: Moving.release(model.gesture.state) }),
      Escaped: () => {
        const { gesture } = model;

        if (gesture === null) {
          return $.evolve({ note: null });
        }
        const start = gesture.broken ? null : Moving.undone(gesture.state);
        const [change] = start === null ? [] : commit(gesture, start);
        const evolved = $.evolve({ gesture: null, note: null, axes: new Map() });

        return change === undefined ? evolved : evolved.send(Sent.Sent, change);
      },
      Opened: ({ part, text }) => $.evolve({ draft: { part, text }, note: null }),
      Typed: ({ text }) =>
        model.draft === null
          ? model
          : $.evolve({ draft: { ...model.draft, text }, note: null }),
      Submitted: () => {
        const { draft } = model;
        const part = draft === null ? undefined : results.parts[draft.part];
        const to =
          draft === null || part?.kind !== "number"
            ? undefined
            : Quantity.typed(draft.text, Quantity.read(part.text));

        if (draft === null) {
          return model;
        }
        if (to === undefined) {
          return $.evolve({
            note: { part: draft.part, text: "Enter a number, such as 1,000,000 or 1m" },
          });
        }
        const held = begin({ part: draft.part }, true);

        return held === null
          ? $.evolve({ draft: null })
          : go(
              { ...held, state: Moving.release(Moving.aim(held.state, to)) },
              { draft: null, note: null },
            );
      },
      Closed: () => $.evolve({ draft: null }),
      Spotted: ({ part, spot }) =>
        $.evolve({ spots: new Map(model.spots).set(part, spot) }),
      Chose: ({ input }) => $.evolve({ input, note: null }),
      Answered: ({ question, solved }) => {
        const { gesture } = model;

        if (gesture === null || gesture.state.asked !== question) {
          return model;
        }
        const value = "value" in solved ? solved.value : null;
        const moved = bindings.find(({ id }) => id === gesture.input);
        const said = saidOf(
          solved,
          moved === undefined ? gesture.input : nameOf(moved),
          gesture.final,
        );

        const short =
          solved.kind === "stopped" ||
          ("shown" in solved && solved.shown === "rushed") ||
          ("reason" in solved &&
            (solved.reason === "too-long" || solved.reason === "outdated"));
        const state = Moving.answered(
          gesture.state,
          question,
          value,
          short && !gesture.final,
        );

        return go(
          { ...gesture, state },
          {
            note: said === null ? null : { part: gesture.place.part, text: said },
          },
        );
      },
      Failed: ({ question, error }) => {
        const { gesture } = model;

        return gesture === null || gesture.state.asked !== question
          ? model
          : go(
              { ...gesture, state: Moving.answered(gesture.state, question, null) },
              {
                note: {
                  part: gesture.place.part,
                  text:
                    error.status === 412
                      ? "This cell changed. Try again"
                      : (error.detail ?? error.title),
                },
              },
            );
      },
      Followed: () => (model.gesture === null ? model : go(model.gesture)),
    });
  },
  view: (h, model) => {
    const { props } = h;
    const { results, bindings } = props;
    const input = inputOf(props, h.reads.sent, model.gesture?.input ?? model.input);
    const blocked = !props.ready || input === undefined;

    /** Which input moves, a way to choose another, and what became of the last try. */
    const about = (part: number) =>
      h.div
        .class("result-about")
        .attr("data-told", model.note?.part === part ? "" : undefined)
        .children(
          input !== undefined &&
            h.label.class("result-input").children(
              "Moves ",
              bindings.length === 1
                ? nameOf(input)
                : h.span.class("result-choice").children(
                    h.select
                      .attr("aria-label", "Input to move")
                      .value(input.id)
                      .on("change", ({ value }) => Message.Chose({ input: value }))
                      .children(
                        bindings.map((binding) =>
                          h.option
                            .key(binding.id)
                            .attr("value", binding.id)
                            .children(nameOf(binding)),
                        ),
                      ),
                    Icon(h, "chevron-down", 12),
                  ),
            ),
          h.p
            .class("result-note")
            .attr("role", "status")
            .children(model.note?.part === part ? model.note.text : ""),
        );

    return Parts.PartsView(
      h,
      results.parts,
      (part) => Media.MediaView(h, part, "live"),
      {
        number: (part, at) => {
          const quantity = Quantity.read(part.text);
          const { draft } = model;

          if (quantity === undefined || input === undefined) {
            return null;
          }

          return h.div.class("result").children(
            h.span
              .key("number")
              .class("result-number")
              .attrs({
                role: "spinbutton",
                tabindex: "0",
                "aria-label": part.label,
                "data-typing": draft?.part === at ? "" : undefined,
                "aria-valuenow": String(quantity.value),
                "aria-valuetext": part.text,
                "aria-disabled": blocked ? "true" : undefined,
              })
              .onMount(
                FollowResult.FollowNumber({
                  value: quantity.value,
                  unit: quantity.unit,
                  blocked,
                }).pipe(
                  Mount.map((gesture) =>
                    FollowResult.Gesture.match(gesture, {
                      Moved: ({ target }) =>
                        Message.Moved({ place: { part: at }, target }),
                      Released: () => Message.Released(),
                      Escaped: () => Message.Escaped(),
                      Pressed: () => Message.Opened({ part: at, text: part.text }),
                      Spotted: () => Message.Followed(),
                    }),
                  ),
                ),
              )
              .children(part.text),
            draft?.part === at &&
              h.form.on("submit", Message.Submitted()).children(
                h.input
                  .key("entry")
                  .class("result-entry")
                  .attrs({
                    type: "text",
                    "aria-label": part.label,
                    enterkeyhint: "done",
                    autocomplete: "off",
                    autocapitalize: "off",
                    spellcheck: "false",
                  })
                  .onMount(FollowResult.TakeField())
                  .value(draft.text)
                  .on("input", ({ value }) => Message.Typed({ text: value }))
                  .on(
                    "keydown",
                    ({ key }) => (key === "Escape" ? Message.Closed() : undefined),
                    { preventDefault: true },
                  ),
              ),
            about(at),
          );
        },
        chart: (part, at) => {
          const drawn = Plot.chart(part, model.axes.get(at));
          const kept = model.spots.get(at);
          const first = lastSpot(part);
          const spot =
            kept !== undefined && drawn.points[kept.series]?.[kept.point]
              ? kept
              : first;

          if (input === undefined || spot === null) {
            return null;
          }
          const { series, point } = spot;
          const where = drawn.points[series]?.[point] ?? { x: 0, y: 0 };
          const value = part.series[series]?.values[point] ?? null;
          const across = part.x[point] ?? "";

          return h.div
            .class("result result-chart")
            .attr("data-xlabel", part.xlabel === undefined ? undefined : "")
            .style({ maxWidth: `${drawn.width}px` })
            .children(
              Parts.ChartDrawing(h, part, drawn),
              h.div
                .class("result-point")
                .style({
                  left: `${(where.x / drawn.width) * 100}%`,
                  top: `${(where.y / drawn.height) * 100}%`,
                })
                .attrs({
                  role: "slider",
                  tabindex: "0",
                  "aria-orientation": "vertical",
                  "aria-label": `${part.series[series]?.name || part.title || "Value"} at ${part.xlabel ?? "x"} ${across}`,
                  "aria-valuemin": String(drawn.axis.low),
                  "aria-valuemax": String(drawn.axis.high),
                  "aria-valuenow": String(value ?? 0),
                  "aria-valuetext": (value ?? 0).toLocaleString("en-US", {
                    maximumSignificantDigits: 6,
                  }),
                  "aria-disabled": blocked ? "true" : undefined,
                })
                .onMount(
                  FollowResult.FollowPoint({
                    value,
                    unit: (drawn.axis.high - drawn.axis.low) / 1000,
                    blocked,
                    width: drawn.width,
                    height: drawn.height,
                    points: drawn.points,
                    axis: drawn.axis,
                    spot,
                  }).pipe(
                    Mount.map((gesture) =>
                      FollowResult.Gesture.match(gesture, {
                        Moved: ({ target }) =>
                          Message.Moved({ place: { part: at, series, point }, target }),
                        Released: () => Message.Released(),
                        Escaped: () => Message.Escaped(),
                        Pressed: () => Message.Followed(),
                        Spotted: (next) => Message.Spotted({ part: at, spot: next }),
                      }),
                    ),
                  ),
                )
                .children(h.span.class("result-dot")),
              about(at),
            );
        },
      },
    );
  },
}).pipe(Component.provide(Solve.Solve.layer));
