/**
 * Runs code while people type it, in cells whose runs can be taken back.
 *
 * The app hosts {@link Typist} beside the drafts, so a try outlives the view it was typed
 * in. `Typing.ts` decides what goes out. Code that fits becomes the cell's, and code that
 * does not stays a draft, which nothing below the cell notices.
 *
 * What is wrong with a draft shows once typing rests, and goes with the key that mends it.
 * The document is saved when typing rests on code that fits.
 *
 * @module
 */
import { Command, UiSchema } from "effect/ui";
import { ToastProvider } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import { Schemas } from "@mori/protocol/Schemas";
import * as Gateway from "@mori/view/Gateway";
import * as Notebook from "@mori/view/Notebook";
import { Effect, Schema } from "effect";
import { failure, notice } from "../../components/Notice.ts";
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
export const Mistake = Schema.Struct({
  /** The cell the error is in, which can be another one. */
  cell: Schema.String,
  message: Schema.String,
  range: Schema.NullOr(Schemas.Range),
});
export type Mistake = typeof Mistake.Type;

/** The cell someone types in, as the page knows it. */
export const Cell = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  name: Schema.String,
  config: Sent.Whole.fields.config,
});
export type Cell = typeof Cell.Type;

const Lane = Schema.Struct({
  text: Schema.Struct({
    code: Schema.String,
    from: Schema.NullOr(Schema.String),
    base: Schema.String,
    version: Schema.Number,
    conflict: Schema.Boolean,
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
  refusal: Schema.NullOr(Schema.Struct({ code: Schema.String, error: Mistake })),
  after: Schema.Number,
  lost: Schema.NullOr(Schema.String),
  behind: Schema.Boolean,
});

/** A cell with someone's typing in it. */
const Entry = Schema.Struct({
  target: Notebook.Target,
  cell: Cell,
  lane: Lane,
  /** The draft as `Drafts.ts` keeps it, apart from what the lane knows better. */
  draft: Draft,
  /** Counts what was typed, so a timer knows whether typing went on since. */
  typed: Schema.Number,
  /** The mistake on screen, with the code it is in. */
  mistake: Schema.NullOr(Schema.Struct({ code: Schema.String, error: Mistake })),
  /** Whether typing rests. */
  resting: Schema.Boolean,
  /** The document that has the cell's code and is not saved, or null. */
  unsaved: Schema.NullOr(Schema.String),
  /** The document whose save was asked for last, or null. */
  saving: Schema.NullOr(Schema.String),
  /** Whether someone asked to run the code whatever comes of the tries. */
  forced: Schema.Boolean,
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
    cell: Cell,
    draft: Draft,
    version: Schema.Number,
    saves: Schema.Boolean,
  },
  /** Someone asked to run the code while a try of it is out. */
  Forced: { target: Notebook.Target, cell: Schema.String },
  /** Someone went on to something else. */
  Left: { target: Notebook.Target, cell: Schema.String },
  /** Someone wants the code back that the cell had, while a try is out. */
  Discarded: { target: Notebook.Target, cell: Schema.String },
  /** The cell's code goes another way from here, as when someone runs or discards it. */
  HandedOver: { target: Notebook.Target, cell: Schema.String },
  /** The page shows new revisions of cells someone typed in. */
  SawCells: {
    target: Notebook.Target,
    cells: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        code: Schema.NullOr(Schema.String),
        etag: Schema.String,
        version: Schema.Number,
      }),
    ),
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
    /** Sends the code as an edit and a run of its own, whether or not it fits. */
    const send = (slot: string, { target, cell, lane, saves }: Entry) =>
      put(slot, null).send(
        Sent.Sent,
        Sent.SentMessage.SentCode({
          target,
          cell: cell.id,
          label: cell.label,
          whole: { code: lane.text.code, name: cell.name, config: cell.config },
          base: { name: lane.text.base, version: lane.text.version },
          save: saves,
        }),
      );
    /** Does what the lane asks for now, and leaves the rest to its answers and timers. */
    const go = (slot: string, entry: Entry) => {
      const now = Date.now();
      const since = entry.lane.out.at(-1)?.since;

      // A try that fits runs the code, and one that is slow to answer makes way.
      if (entry.forced && (since === undefined || now >= since + Typing.patience)) {
        return Typing.isDone(entry.lane)
          ? put(slot, { ...entry, forced: false })
          : send(slot, entry);
      }
      const step = Typing.next(entry.lane, now);

      switch (step._tag) {
        case "Rest":
          return put(slot, entry);
        case "Wait":
          return put(slot, entry).run(
            Wait.make({ for: step.for }).pipe(
              Command.map(() => TypistMessage.Woke({ slot })),
            ),
          );
        case "Send": {
          const { target, cell, lane } = entry;
          const { code, base } = lane.text;
          const key = Gateway.randomId();

          return put(slot, { ...entry, lane: Typing.sent(lane, key, now) }).run(
            Notebook.Try.make({ target, cell: cell.id, code, base, key }).pipe(
              Command.match({
                onSuccess: (tried) => TypistMessage.Answered({ slot, key, tried }),
                onFailure: (error) => TypistMessage.Failed({ slot, key, error }),
              }),
            ),
          );
        }
      }
    };
    /** Goes on after an answer, with the draft as the lane has it. */
    const follow = (slot: string, entry: Entry) => {
      const { target, cell, lane, draft, resting } = entry;
      const { code, from, base, conflict } = lane.text;
      const shown =
        resting && lane.refusal !== null && lane.refusal.code === code
          ? lane.refusal
          : entry.mistake;

      return go(slot, {
        ...entry,
        mistake: conflict || Typing.isDone(lane) ? null : shown,
      }).send(
        Drafts.Drafts,
        Typing.isDone(lane)
          ? Drafts.DraftsMessage.DroppedDrafts({ target, cells: [cell.id] })
          : Drafts.DraftsMessage.KeptDraft({
              target,
              cell: cell.id,
              draft: { ...draft, code, from, base, conflict },
            }),
      );
    };
    /** Saves what typing left, if there is something to save. */
    const save = (slot: string, entry: Entry) => {
      const { target, cell, unsaved: document, saves } = entry;

      return !saves || document === null || document === entry.saving
        ? $.model
        : put(slot, { ...entry, saving: document })
            .run(
              Wait.make({ for: told }).pipe(
                Command.map(() => TypistMessage.Saved({ slot, document })),
              ),
            )
            .send(
              Sent.Sent,
              Sent.SentMessage.AskedSave({ target, label: cell.label, document }),
            );
    };

    return TypistMessage.match(message, {
      Typed: ({ target, cell, draft, version, saves }) => {
        const slot = slotOf(target, cell.id);
        const before = lanes.get(slot);
        const { code, from, base, conflict } = draft;
        const text = { code, from, base, version, conflict };
        const lane =
          before === undefined
            ? Typing.begun<Mistake>(text)
            : Typing.typed(before.lane, { ...before.lane.text, code });
        const entry: Entry = {
          target,
          cell,
          lane,
          draft,
          typed: (before?.typed ?? 0) + 1,
          mistake: before?.mistake ?? null,
          resting: false,
          unsaved: before?.unsaved ?? null,
          saving: before?.saving ?? null,
          forced: false,
          saves,
        };
        const later = { slot, typed: entry.typed };

        return go(slot, entry).run(
          Wait.make({ for: calm }).pipe(Command.map(() => TypistMessage.Rested(later))),
          Wait.make({ for: settled }).pipe(
            Command.map(() => TypistMessage.Settled(later)),
          ),
        );
      },
      Woke: ({ slot }) => {
        const entry = lanes.get(slot);

        return entry === undefined ? $.model : follow(slot, entry);
      },
      Rested: ({ slot, typed }) => {
        const entry = lanes.get(slot);

        return entry?.typed === typed
          ? follow(slot, { ...entry, resting: true })
          : $.model;
      },
      Settled: ({ slot, typed }) => {
        const entry = lanes.get(slot);

        return entry?.typed === typed ? save(slot, entry) : $.model;
      },
      Saved: ({ slot, document }) => {
        const entry = lanes.get(slot);

        return entry?.unsaved === document
          ? put(slot, { ...entry, unsaved: null })
          : $.model;
      },
      Left: ({ target, cell }) => {
        const slot = slotOf(target, cell);
        const entry = lanes.get(slot);

        if (entry === undefined) {
          return $.model;
        }
        const { lane } = entry;

        // Only another cell minds this code, which is where the person may be going.
        return lane.refusal?.code === lane.text.code &&
          lane.refusal.error.cell !== cell &&
          !lane.text.conflict
          ? send(slot, entry)
          : save(slot, entry);
      },
      Forced: ({ target, cell }) => {
        const slot = slotOf(target, cell);
        const entry = lanes.get(slot);

        return entry === undefined
          ? $.model
          : go(slot, { ...entry, forced: true }).run(
              Wait.make({ for: Typing.patience }).pipe(
                Command.map(() => TypistMessage.Woke({ slot })),
              ),
            );
      },
      Discarded: ({ target, cell }) => {
        const slot = slotOf(target, cell);
        const entry = lanes.get(slot);
        const code = entry?.lane.text.from ?? null;

        return entry === undefined || code === null
          ? $.model
          : follow(slot, {
              ...entry,
              lane: Typing.typed(entry.lane, { ...entry.lane.text, code }),
              mistake: null,
            });
      },
      HandedOver: ({ target, cell }) => put(slotOf(target, cell), null),
      SawCells: ({ target, cells }) => {
        const next = new Map(lanes);
        const moved: Array<string> = [];

        for (const cell of cells) {
          const slot = slotOf(target, cell.id);
          const entry = next.get(slot);

          if (entry === undefined) {
            continue;
          }
          const lane = Typing.seen(entry.lane, cell);

          if (lane !== entry.lane) {
            next.set(slot, { ...entry, lane });
            moved.push(slot);
          } else if (Typing.isDone(lane) && cell.version > lane.text.version) {
            // Someone else goes on with a cell this page is done with.
            next.delete(slot);
          }
        }

        return $.evolve({ lanes: next }).run(
          ...moved.map((slot) =>
            Wait.make({ for: 0 }).pipe(Command.map(() => TypistMessage.Woke({ slot }))),
          ),
        );
      },
      Answered: ({ slot, key, tried }) => {
        const entry = lanes.get(slot);

        if (entry === undefined || !entry.lane.out.some((each) => each.key === key)) {
          return $.model;
        }
        const { target, cell, lane } = entry;

        switch (tried._tag) {
          case "Refused": {
            const { cell: at, message, range } = tried;

            return follow(slot, {
              ...entry,
              lane: Typing.refused(lane, key, { cell: at, message, range }),
            });
          }
          case "Stopped":
            return follow(slot, {
              ...entry,
              lane: Typing.stopped(lane, key, Date.now()),
            });
          case "Accepted": {
            const { accepted } = tried;
            const revision = Notebook.revisionOf(accepted, cell.id);
            const code = lane.out.find((each) => each.key === key)?.code;

            if (revision === undefined || code === undefined) {
              return follow(slot, {
                ...entry,
                lane: Typing.lost(lane, key, Date.now()),
              });
            }
            const next: Entry = {
              ...entry,
              lane: Typing.accepted(lane, key, revision),
              mistake: null,
              unsaved: code === lane.text.from ? entry.unsaved : accepted.document,
            };
            const step = follow(slot, next).send(
              Sent.Sent,
              Sent.SentMessage.WroteCell({
                target,
                cell: cell.id,
                whole: { code, name: cell.name, config: cell.config },
                base: { name: lane.text.base, version: lane.text.version },
                revision: { name: revision.etag, version: revision.version },
              }),
            );

            // Typing rested before the answer came, so no timer is left to save.
            return step.run(
              Wait.make({ for: settled }).pipe(
                Command.map(() => TypistMessage.Settled({ slot, typed: entry.typed })),
              ),
            );
          }
        }
      },
      Failed: ({ slot, key, error }) => {
        const entry = lanes.get(slot);

        if (entry === undefined || !entry.lane.out.some((each) => each.key === key)) {
          return $.model;
        }
        const { lane } = entry;

        if (error.status === 412) {
          return follow(slot, {
            ...entry,
            lane: Typing.stale(lane, key, error.current),
          });
        }
        if (error.status === 0) {
          return follow(slot, { ...entry, lane: Typing.lost(lane, key, Date.now()) });
        }

        // The host cannot try the code at all, so typing goes on without it.
        return put(slot, null).send(ToastProvider, notice(failure(error)));
      },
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
      ({ target, saves, unsaved, lane }) =>
        saves &&
        (unsaved !== null || lane.out.length > 0) &&
        target.host === host &&
        target.notebook === notebook,
    );
