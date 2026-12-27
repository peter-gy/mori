/**
 * Runs code while people type it, in cells whose runs can be taken back.
 *
 * The app hosts {@link Typist} beside the drafts, so a try outlives the view it was typed
 * in. `Typing.ts` decides what goes out and what an answer means, and everything here does
 * what it says. Code that fits becomes the cell's, and code that does not stays a draft,
 * which nothing below the cell notices.
 *
 * What is wrong with a draft shows once typing rests, and goes with the key that mends it.
 *
 * @module
 */
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Schemas } from "@mori/protocol/Schemas";
import * as Gateway from "@mori/view/Gateway";
import * as Notebook from "@mori/view/Notebook";
import { Effect, Schema } from "effect";
import { Draft } from "./Draft.ts";
import * as Drafts from "./Drafts.ts";
import * as Sent from "./Sent.ts";
import * as Typing from "./Typing.ts";

/** How long typing rests before a mistake shows, in milliseconds. */
const calm = 600;
/** How long typing rests before the document is saved, in milliseconds. */
const settled = 1200;
/** How long the page takes at most to show that the document is saved, in milliseconds. */
const told = 1000;

/** Why a cell's code does not run. */
const Mistake = Schema.Struct({
  /** The cell the error is in, which can be another one. */
  cell: Schema.String,
  message: Schema.String,
  range: Schema.NullOr(Schemas.Range),
});
type Mistake = typeof Mistake.Type;

/** What a cell has besides its code, which its revision names as well. */
const Settings = Schema.Struct({
  name: Schema.String,
  config: Sent.Whole.fields.config,
});

/** A revision of a cell. */
export const Revision = Schema.Struct({
  code: Schema.String,
  etag: Schema.String,
  version: Schema.Number,
  settings: Settings,
  document: Schema.NullOr(Schema.String),
});
type Revision = typeof Revision.Type;

const Lane = Schema.Struct({
  text: Schema.Struct({
    code: Schema.String,
    from: Schema.NullOr(Schema.String),
    base: Schema.String,
    version: Schema.Number,
    conflict: Schema.Boolean,
    settings: Settings,
  }),
  out: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      code: Schema.String,
      base: Schema.String,
      since: Schema.Number,
    }),
  ),
  last: Schema.NullOr(Schema.String),
  refusal: Schema.NullOr(
    Schema.Struct({
      code: Schema.String,
      error: Mistake,
      version: Schema.NullOr(Schema.Number),
    }),
  ),
  document: Schema.Number,
  after: Schema.Number,
  lost: Schema.Array(Schema.String),
  behind: Schema.Boolean,
  theirs: Schema.NullOr(Revision),
  forced: Schema.Boolean,
  handed: Schema.NullOr(Schema.String),
  unsaved: Schema.NullOr(
    Schema.Struct({ document: Schema.String, since: Schema.Number }),
  ),
  saving: Schema.NullOr(Schema.String),
});

/** A cell with someone's typing in it. */
const Entry = Schema.Struct({
  target: Notebook.Target,
  cell: Schema.String,
  label: Schema.String,
  lane: Lane,
  /** The draft as `Drafts.ts` keeps it, apart from what the lane knows better. */
  draft: Draft,
  /** Counts what was typed, so a timer knows whether typing went on since. */
  typed: Schema.Number,
  /** The mistake on screen, with the code it is in. */
  mistake: Lane.fields.refusal,
  /** Whether typing rests. */
  resting: Schema.Boolean,
  /** Whether the notebook takes saves. */
  saves: Schema.Boolean,
});
type Entry = typeof Entry.Type;

/** Passes some time. */
const Wait = Command.make(
  "Wait",
  { args: { for: Schema.Number } },
  ({ for: milliseconds }) => Effect.sleep(milliseconds),
);

export const TypistMessage = UiSchema.TaggedEnum({
  /** Someone changed the code of a cell that can run as it is typed. */
  Typed: {
    target: Notebook.Target,
    cell: Schema.String,
    label: Schema.String,
    draft: Draft,
    /** The cell as the page knows it, which the first key goes over. */
    shown: Revision,
    saves: Schema.Boolean,
  },
  /** Someone asked to run the code while a try of it is out. */
  Forced: { target: Notebook.Target, cell: Schema.String },
  /** Someone went on to something else. */
  Left: { target: Notebook.Target, cell: Schema.String },
  /** Someone wants the code back that the cell had, while a try is out. */
  Discarded: { target: Notebook.Target, cell: Schema.String },
  /** Someone runs the code as it is, with nothing of it on its way. */
  HandedOver: { target: Notebook.Target, cell: Schema.String },
  /** The page shows cells someone typed in. */
  SawCells: {
    target: Notebook.Target,
    /** The document version the page shows. */
    document: Schema.Number,
    cells: Schema.Array(Schema.Struct({ id: Schema.String, shown: Revision })),
  },
  /** A lane that waited looks again. */
  Woke: { slot: Schema.String },
  Rested: { slot: Schema.String, typed: Schema.Number },
  Settled: { slot: Schema.String, typed: Schema.Number },
  /** The save of a document has had its time. */
  Saved: { slot: Schema.String, document: Schema.String },
  Answered: { slot: Schema.String, key: Schema.String, tried: Notebook.Tried },
  Failed: {
    slot: Schema.String,
    key: Schema.String,
    error: Notebook.OperationFailed,
  },
});
type TypistMessage = typeof TypistMessage.Type;

const slotOf = ({ host, notebook }: Notebook.Target, cell: string) =>
  JSON.stringify([host, notebook, cell]);

const Lanes = Schema.ReadonlyMap(Schema.String, Entry);
type Lanes = typeof Lanes.Type;

/** Holds the typing of every cell for the views below the app. */
export const Typist = Html.component({
  name: "Typist",
  props: Schema.Struct({}),
  model: Schema.Struct({ lanes: Lanes }),
  message: TypistMessage,
  restore: false,
  shares: {
    value: ({ model: { lanes } }): Lanes => lanes,
    receives: ["Typed", "Forced", "Left", "Discarded", "HandedOver", "SawCells"],
  },
}).make({
  init: () => ({ lanes: new Map() }),
  update: ($, message) => {
    const { lanes } = $.model;
    const put = (slot: string, entry: Entry | null) => {
      const next = new Map(lanes);

      if (entry === null) {
        next.delete(slot);
      } else {
        next.set(slot, entry);
      }

      return $.evolve({ lanes: next });
    };
    const wait = (milliseconds: number, then: TypistMessage) =>
      Wait.make({ for: milliseconds }).pipe(Command.map(() => then));
    /** Writes the text into the cell and runs it, whether or not it fits. */
    const write = (slot: string, entry: Entry) => {
      const { target, cell, label, lane, saves } = entry;
      const { code, base, version, settings } = lane.text;

      return put(slot, { ...entry, lane: Typing.handed(lane), mistake: null }).send(
        Sent.Sent,
        Sent.SentMessage.SentCode({
          target,
          cell,
          label,
          whole: { code, ...settings },
          base: { name: base, version },
          save: saves,
        }),
      );
    };
    /** Does what the lane asks for now, and leaves the rest to its answers and timers. */
    const go = (slot: string, entry: Entry) => {
      const now = Date.now();
      const { target, cell, lane, resting, saves } = entry;
      const step = Typing.next(lane, now);
      const document = saves ? Typing.due(lane, now, resting) : null;

      switch (step._tag) {
        case "Write":
          return write(slot, entry);
        case "Rest":
          return document === null ? put(slot, entry) : save(slot, entry, document);
        case "Wait":
          return put(slot, entry).run(wait(step.for, TypistMessage.Woke({ slot })));
        case "Try": {
          const { code, base } = lane.text;
          const key = Gateway.randomId();

          return put(slot, { ...entry, lane: Typing.sent(lane, key, now) }).run(
            Notebook.Try.make({ target, cell, code, base, key }).pipe(
              Command.match({
                onSuccess: (tried) => TypistMessage.Answered({ slot, key, tried }),
                onFailure: (error) => TypistMessage.Failed({ slot, key, error }),
              }),
            ),
          );
        }
      }
    };
    const save = (slot: string, entry: Entry, document: string) => {
      const { target, label, lane } = entry;

      return put(slot, { ...entry, lane: Typing.saves(lane, document) })
        .run(wait(told, TypistMessage.Saved({ slot, document })))
        .send(Sent.Sent, Sent.SentMessage.AskedSave({ target, label, document }));
    };
    /** Goes on after something changed, with the draft as the lane has it. */
    const follow = (slot: string, entry: Entry) => {
      const { target, cell, lane, draft, resting } = entry;
      const { code, from, base, conflict } = lane.text;
      const done = Typing.isDone(lane);
      const shown =
        resting && lane.refusal?.code === code ? lane.refusal : entry.mistake;

      return go(slot, { ...entry, mistake: conflict || done ? null : shown }).send(
        Drafts.Drafts,
        done
          ? Drafts.DraftsMessage.DroppedDrafts({ target, cells: [cell] })
          : Drafts.DraftsMessage.KeptDraft({
              target,
              cell,
              draft: { ...draft, code, from, base, conflict },
            }),
      );
    };
    /** Takes a step of the lane in `slot`, if someone types there. */
    const change = (slot: string, step: (entry: Entry) => Partial<Entry>) => {
      const entry = lanes.get(slot);

      return entry === undefined ? $.model : follow(slot, { ...entry, ...step(entry) });
    };
    /** Takes the answer to the try `key`, if the lane still waits for one. */
    const answer = (
      slot: string,
      key: string,
      step: (lane: Entry["lane"], entry: Entry) => Entry["lane"],
    ) =>
      lanes.get(slot)?.lane.out.some((each) => each.key === key) === true
        ? change(slot, (entry) => ({ lane: step(entry.lane, entry) }))
        : $.model;

    return TypistMessage.match(message, {
      Typed: ({ target, cell, label, draft, shown, saves }) => {
        const slot = slotOf(target, cell);
        const before = lanes.get(slot);
        const { code, from, base, conflict } = draft;
        const { version, settings } = shown;
        // The page can know a revision that it wrote itself and that the stream has not shown.
        const lane = Typing.typed(
          (before && Typing.seen(before.lane, shown, Date.now())) ??
            Typing.begun<Mistake, Revision["settings"]>({
              code,
              from,
              base,
              conflict,
              version,
              settings,
            }),
          code,
        );
        const typed = (before?.typed ?? 0) + 1;
        const mistake = before?.mistake ?? null;

        return go(slot, {
          target,
          cell,
          label,
          lane,
          draft,
          typed,
          mistake,
          resting: false,
          saves,
        }).run(
          wait(calm, TypistMessage.Rested({ slot, typed })),
          wait(settled, TypistMessage.Settled({ slot, typed })),
        );
      },
      Woke: ({ slot }) => change(slot, () => ({})),
      Rested: ({ slot, typed }) =>
        lanes.get(slot)?.typed === typed
          ? change(slot, () => ({ resting: true }))
          : $.model,
      Settled: ({ slot, typed }) =>
        lanes.get(slot)?.typed === typed ? change(slot, () => ({})) : $.model,
      Saved: ({ slot, document }) =>
        change(slot, ({ lane }) => ({
          lane: Typing.saved(lane, document, Date.now()),
        })),
      Forced: ({ target, cell }) =>
        change(slotOf(target, cell), ({ lane }) => ({ lane: Typing.forced(lane) })),
      Left: ({ target, cell }) => {
        const slot = slotOf(target, cell);
        const entry = lanes.get(slot);

        if (entry === undefined) {
          return $.model;
        }

        return Typing.writesOnLeaving(entry.lane, cell)
          ? write(slot, entry)
          : go(slot, { ...entry, resting: true });
      },
      Discarded: ({ target, cell }) =>
        change(slotOf(target, cell), ({ lane }) => ({
          lane: Typing.typed(lane, lane.text.from ?? lane.text.code),
          mistake: null,
        })),
      HandedOver: ({ target, cell }) => {
        const slot = slotOf(target, cell);
        const entry = lanes.get(slot);

        return entry === undefined
          ? $.model
          : put(slot, { ...entry, lane: Typing.handed(entry.lane), mistake: null });
      },
      SawCells: ({ target, document, cells }) => {
        const next = new Map(lanes);
        const moved: Array<string> = [];

        for (const { id, shown } of cells) {
          const slot = slotOf(target, id);
          const entry = next.get(slot);

          if (entry === undefined) {
            continue;
          }
          const lane = Typing.seen(
            Typing.moved(entry.lane, document),
            shown,
            Date.now(),
          );

          if (lane === entry.lane) {
            continue;
          }
          if (Typing.isOver(lane)) {
            // Someone else goes on with a cell this page is done with.
            next.delete(slot);
          } else {
            next.set(slot, { ...entry, lane });
            moved.push(slot);
          }
        }

        return $.evolve({ lanes: next }).run(
          ...moved.map((slot) => wait(0, TypistMessage.Woke({ slot }))),
        );
      },
      Answered: ({ slot, key, tried }) => {
        const now = Date.now();

        switch (tried._tag) {
          case "Refused": {
            const { cell, message, range } = tried;

            return answer(slot, key, (lane) =>
              Typing.refused(lane, key, { cell, message, range }),
            );
          }
          case "Ended":
            return answer(slot, key, (lane, { cell }) =>
              Typing.refused(
                lane,
                key,
                {
                  cell,
                  message: "The runtime is stopped. Run the cell to start it",
                  range: null,
                },
                true,
              ),
            );
          case "Stopped":
            return answer(slot, key, (lane, { cell }) =>
              Typing.stopped(
                lane,
                key,
                tried.by,
                { cell, message: "This was stopped before its end", range: null },
                now,
              ),
            );
          case "Accepted": {
            const { accepted, changed } = tried;
            const entry = lanes.get(slot);
            const own = entry?.lane.out.find((each) => each.key === key);
            const written =
              entry === undefined
                ? undefined
                : Notebook.revisionOf(accepted, entry.cell);

            if (entry === undefined || own === undefined || written === undefined) {
              return answer(slot, key, (lane) => Typing.lost(lane, key, now));
            }
            const { target, cell, lane } = entry;
            const next = Typing.accepted(
              lane,
              key,
              written,
              { document: accepted.document, changed },
              now,
            );

            // The editor shows what the page wrote until the stream has it. Without this
            // it would fall back to the code from before, and the caret with it.
            return follow(slot, { ...entry, lane: next }).send(
              Sent.Sent,
              Sent.SentMessage.WroteCell({
                target,
                cell,
                whole: { code: own.code, ...lane.text.settings },
                base: { name: lane.text.base, version: lane.text.version },
                revision: { name: written.etag, version: written.version },
              }),
            );
          }
        }
      },
      Failed: ({ slot, key, error }) =>
        answer(slot, key, (lane, { cell }) => {
          switch (error.status) {
            case 0:
              return Typing.lost(lane, key, Date.now());
            // The runtime is on its way, or on its way out.
            case 409:
              return Typing.delayed(lane, key, Date.now());
            case 412:
              return Typing.stale(lane, key);
            default:
              return Typing.refused(lane, key, {
                cell,
                message: error.detail ?? error.title,
                range: null,
              });
          }
        }),
    });
  },
});

/** The typing in a cell, or undefined while nobody typed in it. */
export const of = (lanes: Lanes, target: Notebook.Target, cell: string) =>
  lanes.get(slotOf(target, cell));

/** Whether typing in the notebook goes on, or ended with code that is about to be saved. */
export const willSave = (lanes: Lanes, { host, notebook }: Notebook.Target) =>
  lanes
    .values()
    .some(
      ({ target, saves, lane }) =>
        saves &&
        (lane.unsaved !== null || lane.out.length > 0) &&
        target.host === host &&
        target.notebook === notebook,
    );
