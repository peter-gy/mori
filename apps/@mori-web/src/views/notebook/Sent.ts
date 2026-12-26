/**
 * Everything the page asked a host to do that is not through: code and values on their
 * way into cells, live inputs, and the runs and saves that follow.
 *
 * The app hosts {@link Sent}, so work outlives the view it was asked in, and every view of
 * a cell shows the same: a cell is locked while its code is out, and a control shows the
 * person's last value. `ValueWrites.ts` decides what goes out and on top of which revision.
 *
 * The tab keeps the work too, in the same task as the key press that asked for it. A page
 * that loads sends what was out once more under the same key, which the host answers
 * once, and shows it and its result as it would have without the reload. Hosts remember a
 * request for five minutes. Code that waited longer stays a draft, a run that did is
 * dropped with a notice, and a value goes out anew, since the revision it names keeps it
 * from replacing a later one.
 *
 * A change of a cell carries the whole cell, so nothing here waits for the stream. Where
 * two controls share a cell, one waits until the page shows what the other wrote.
 *
 * @module
 */
import { Command, UiSchema } from "effect/ui";
import { ToastProvider } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import type * as EditPlan from "@mori/clients/Edit";
import * as Gateway from "@mori/view/Gateway";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as TabStorage from "@mori/view/TabStorage";
import { Clock, Effect, Schema } from "effect";
import { askBeforeUnload } from "../../components/BeforeUnload.ts";
import { keys } from "../../components/KeptWork.ts";
import { failure, notice } from "../../components/Notice.ts";
import {
  SaveDecisionProvider,
  decide,
  overtaken,
} from "../../components/SaveDecision.ts";
import * as ValueWrites from "../inputs/ValueWrites.ts";
import { Revision, Writes } from "../inputs/Writes.ts";
import * as DraftEdits from "./DraftEdits.ts";
import * as Drafts from "./Drafts.ts";

/** A revision of a cell, by its etag and the document version that wrote it. */
export const Known = Revision;

/** What a change is made to. */
export const Place = Schema.Union([
  Schema.TaggedStruct("Code", { cell: Schema.String }),
  Schema.TaggedStruct("Parameter", { cell: Schema.String, name: Schema.String }),
  Schema.TaggedStruct("Binding", { runtime: Schema.String, id: Schema.String }),
  /** A cell's name or settings, which their view writes itself. */
  Schema.TaggedStruct("Cell", { cell: Schema.String }),
]);
export type Place = typeof Place.Type;

/** A cell as a change leaves it. */
export const Whole = Schema.Struct({
  code: Schema.String,
  name: Schema.String,
  config: Snapshot.CellConfig,
});
export type Whole = typeof Whole.Type;

/** A value, and for one in a cell the cell with it. */
const Change = Schema.Struct({ value: Schema.Json, cell: Schema.NullOr(Whole) });
type Change = typeof Change.Type;

/** The changes made at one place. */
const Entry = Schema.Struct({
  target: Notebook.Target,
  place: Place,
  /** How the place is called, to name it in a notice. */
  label: Schema.String,
  writes: Writes(Change),
  /** Names the request that is out, and when it went, in epoch milliseconds. */
  key: Schema.String,
  since: Schema.Number,
  /** Whether the cell runs after its change, and whether the document is saved. */
  run: Schema.Boolean,
  save: Schema.Boolean,
  /** The change the host refused, until the next one or until someone lets it go. */
  refused: Schema.NullOr(
    Schema.Struct({
      value: Schema.Json,
      /** Whether someone else's change was the reason. */
      stale: Schema.Boolean,
      message: Schema.String,
    }),
  ),
  /** The live input as the last answer gave it, which the stream may not show yet. */
  binding: Schema.NullOr(Snapshot.Binding),
  /** Whether the runtime that had the live input is gone. */
  retired: Schema.Boolean,
  /** Whether the page before this one sent it. */
  resumed: Schema.Boolean,
});
type Entry = typeof Entry.Type;

/** Cells to run and a document to save, on their way. */
const Following = Schema.Struct({
  key: Schema.String,
  since: Schema.Number,
  target: Notebook.Target,
  label: Schema.String,
  cells: Schema.Array(
    Schema.Struct({ id: Schema.String, etag: Schema.optionalKey(Schema.String) }),
  ),
  document: Schema.NullOr(Schema.String),
  /** The cell whose change it follows, that change's version, and whether it was code. */
  after: Schema.NullOr(
    Schema.Struct({
      cell: Schema.String,
      version: Schema.Number,
      code: Schema.Boolean,
    }),
  ),
});
type Following = typeof Following.Type;

/** What is on its way, by place and in the order it was asked. */
export const Work = Schema.Struct({
  entries: Schema.ReadonlyMap(Schema.String, Entry),
  following: Schema.Array(Following),
});
export type Work = typeof Work.Type;

/** Nothing on its way. */
const none: Work = { entries: new Map(), following: [] };

const kept = TabStorage.slot(keys.sent, Work);

/** How long after it went out a change can still be sent under its key. */
const changeFor = 180_000;
/** The same for a run and its save, which take a minute each. */
const followFor = 120_000;

/** What a page that loads goes on with, and what it is too late for. */
interface Loaded {
  readonly work: Work;
  readonly late: ReadonlyArray<string>;
}

/** The work the tab keeps. */
export const stored = Effect.gen(function* () {
  const work = (yield* kept.read) ?? none;
  const now = yield* Clock.currentTimeMillis;
  const late: Array<string> = [];
  const entries = new Map<string, Entry>();
  for (const [slot, entry] of work.entries) {
    const young = now - entry.since < changeFor;
    // Its draft is still there to be sent again.
    if (young || entry.place._tag !== "Code") {
      entries.set(slot, {
        ...entry,
        resumed: true,
        key: young ? entry.key : Gateway.randomId(),
        since: young ? entry.since : now,
      });
    }
  }
  const following = work.following.filter((follow) => {
    const young = now - follow.since < followFor;
    if (!young) {
      late.push(follow.label);
    }
    return young;
  });

  return { work: { entries, following }, late } satisfies Loaded;
});

/** Keeps the work for the tab, and answers whether the browser took it. */
export class KeepWork extends Command.Service<KeepWork>()("web/notebook/KeepWork", {
  args: { work: Work },
  success: Schema.Boolean,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      TabStorage.TabStorage,
      (storage) =>
        ({ work }: { work: Work }) =>
          kept
            .write(isIdle(work) ? undefined : work)
            .pipe(Effect.provideService(TabStorage.TabStorage, storage)),
    ),
  );
}

export const SentMessage = UiSchema.TaggedEnum({
  /** Someone asked to write a draft into its cell, over the etag `base`, and to run it. */
  SentCode: {
    target: Notebook.Target,
    cell: Schema.String,
    label: Schema.String,
    whole: Whole,
    base: Revision,
    save: Schema.Boolean,
  },
  /** Someone settled a control on `value`, having begun at the revision `seen`. */
  ChangedValue: {
    target: Notebook.Target,
    place: Place,
    label: Schema.String,
    value: Schema.Json,
    /** The cell with the value in it, or null for a live input. */
    whole: Schema.NullOr(Whole),
    seen: Revision,
    run: Schema.Boolean,
    save: Schema.Boolean,
  },
  /** Someone asked to run cells as they are. */
  AskedRun: {
    target: Notebook.Target,
    label: Schema.String,
    cells: Following.fields.cells,
  },
  /** Someone's typing came to rest on code that is worth keeping. */
  AskedSave: {
    target: Notebook.Target,
    label: Schema.String,
    document: Schema.String,
  },
  /** A view changed a cell, and the host has it as `revision`. */
  WroteCell: {
    target: Notebook.Target,
    cell: Schema.String,
    whole: Whole,
    base: Revision,
    revision: Revision,
  },
  /** Someone let a refused value go, or a cell is gone. */
  LetGo: { target: Notebook.Target, place: Place },
  /** Someone stopped the runtime, so nothing that has not run yet should. */
  StoppedRuntime: { target: Notebook.Target },
  Loaded: { late: Schema.Array(Schema.String) },
  SucceededWrite: {
    slot: Schema.String,
    key: Schema.String,
    accepted: Notebook.Accepted,
  },
  SucceededCommit: {
    slot: Schema.String,
    key: Schema.String,
    binding: Snapshot.Binding,
  },
  FailedChange: {
    slot: Schema.String,
    key: Schema.String,
    error: Notebook.OperationFailed,
  },
  Settled: { key: Schema.String, settled: Notebook.Settled },
  /** The browser took the work to keep, or refused it. */
  Kept: { kept: Schema.Boolean },
});
type SentMessage = typeof SentMessage.Type;

/** Lets a page that loads say what it was too late for. */
export const Greet = Command.make("Greet", { args: {} }, () => Effect.void);

/** The notice for runs that a page that loaded could not finish. */
export const tooLate = (labels: ReadonlyArray<string>) =>
  notice({
    id: "sent-too-late",
    title: `Didn't finish running ${labels.join(", ")}`,
    description:
      "The page was away for too long to go on with it. Run it again if you still need it.",
    type: "error",
  });

const slotOf = ({ host, notebook }: Notebook.Target, place: Place) =>
  JSON.stringify([
    host,
    notebook,
    place._tag,
    ...(place._tag === "Parameter"
      ? [place.cell, place.name]
      : place._tag === "Binding"
        ? [place.runtime, place.id]
        : [place.cell]),
  ]);

const isOut = ({ writes }: Entry) => writes.sending !== null || writes.next !== null;

const isIdle = ({ entries, following }: Work) =>
  following.length === 0 && !entries.values().some(isOut);

/** What a page that loads needs of the work. */
const toKeep = ({ entries, following }: Work): Work => ({
  entries: new Map([...entries].filter(([, entry]) => isOut(entry))),
  following,
});

const cellOf = (place: Place) => (place._tag === "Binding" ? undefined : place.cell);

/** The changes of a cell, at whichever of its places. */
const inCell = ({ entries }: Work, target: Notebook.Target, cell: string) =>
  [...entries.values()].filter(
    (entry) =>
      entry.target.host === target.host &&
      entry.target.notebook === target.notebook &&
      cellOf(entry.place) === cell,
  );

/** A whole cell as an edit takes it. */
export const toCell = (id: string, { code, name, config }: Whole) => ({
  id,
  code,
  name,
  config: {
    column: config.column,
    disabled: config.disabled,
    hide_code: config.hideCode,
    expand_output: config.expandOutput,
  } satisfies EditPlan.NewCell["config"],
});

const fresh = (target: Notebook.Target, place: Place, label: string): Entry => ({
  target,
  place,
  label,
  writes: ValueWrites.initial,
  key: "",
  since: 0,
  run: false,
  save: false,
  refused: null,
  binding: null,
  retired: false,
  resumed: false,
});

/** The request of an entry's change that is out. */
const request = (slot: string, { target, place, writes, key }: Entry) => {
  const { sending } = writes;
  if (sending === null) {
    return [];
  }
  const { value, base } = sending;
  const onFailure = (error: Notebook.OperationFailed) =>
    SentMessage.FailedChange({ slot, key, error });
  if (place._tag === "Binding") {
    return [
      Notebook.CommitBinding.make({
        target,
        id: place.id,
        commit: {
          runtime_id: place.runtime,
          revision: base.version,
          value: value.value,
        },
        key,
      }).pipe(
        Command.match({
          onSuccess: (binding) => SentMessage.SucceededCommit({ slot, key, binding }),
          onFailure,
        }),
      ),
    ];
  }
  return value.cell === null
    ? []
    : [
        Notebook.Write.make({
          target,
          cell: toCell(place.cell, value.cell),
          base: base.name,
          key,
        }).pipe(
          Command.match({
            onSuccess: (accepted) =>
              SentMessage.SucceededWrite({ slot, key, accepted }),
            onFailure,
          }),
        ),
      ];
};

const settle = ({ target, cells, document, key }: Following) =>
  Notebook.Settle.make({ target, cells, document, key }).pipe(
    Command.map((settled) => SentMessage.Settled({ key, settled })),
  );

/** The work that follows a change, if any. */
const asks = (follow: Omit<Following, "key" | "since">): ReadonlyArray<Following> =>
  follow.cells.length === 0 && follow.document === null
    ? []
    : [{ ...follow, key: Gateway.randomId(), since: Date.now() }];

/** Holds the work for the views below the app, and sends it. */
export const Sent = Html.component({
  name: "Sent",
  props: Schema.Struct({
    /** Reads the work the tab keeps, which the provider goes on with. */
    stored: Schema.optional(TabStorage.Reader<Loaded>()),
  }),
  model: Schema.Struct({
    ...Work.fields,
    /** Whether the browser took the latest work to keep. */
    kept: Schema.Boolean,
  }),
  message: SentMessage,
  restore: false,
  reads: { drafts: Drafts.Drafts },
  shares: {
    value: ({ model: { entries, following } }): Work => ({ entries, following }),
    receives: [
      "SentCode",
      "ChangedValue",
      "AskedRun",
      "AskedSave",
      "WroteCell",
      "LetGo",
      "StoppedRuntime",
    ],
  },
}).make({
  init: ($) => {
    const { work, late } = $.props.stored?.() ?? { work: none, late: [] };
    return $.set({ ...work, kept: true }).run(
      ...[...work.entries].flatMap(([slot, entry]) => [...request(slot, entry)]),
      ...work.following.map(settle),
      ...(late.length === 0
        ? []
        : [Greet.make({}).pipe(Command.map(() => SentMessage.Loaded({ late })))]),
    );
  },
  update: ($, message) => {
    const { entries, following } = $.model;

    /** Goes on with `work`, which the tab keeps in this very task. */
    const go = (work: Work) =>
      $.evolve(work).run(
        KeepWork.make({ work: toKeep(work) }).pipe(
          Command.map((taken) => SentMessage.Kept({ kept: taken })),
        ),
      );
    const withEntry = (slot: string, entry: Entry): Work => ({
      entries: new Map(entries).set(slot, entry),
      following,
    });
    /** Takes a step at `entry`'s place, and sends the change it asks for. */
    const follow = (
      slot: string,
      entry: Entry,
      { state, write }: ValueWrites.Step<Change>,
      asked: ReadonlyArray<Following> = [],
    ) => {
      const next: Entry =
        write === null
          ? { ...entry, writes: state }
          : { ...entry, writes: state, key: Gateway.randomId(), since: Date.now() };
      const work = withEntry(slot, next);
      return go({ ...work, following: [...following, ...asked] }).run(
        ...(write === null ? [] : request(slot, next)),
        ...asked.map(settle),
      );
    };
    return SentMessage.match(message, {
      SentCode: ({ target, cell, label, whole, base, save }) => {
        const place: Place = { _tag: "Code", cell };
        const slot = slotOf(target, place);
        const entry = entries.get(slot) ?? fresh(target, place, label);
        if (inCell($.model, target, cell).some(isOut)) {
          return $.model;
        }
        const write = { value: { value: whole.code, cell: whole }, base };
        return follow(
          slot,
          { ...entry, label, run: true, save, refused: null },
          { state: { ...entry.writes, sending: write }, write },
        );
      },
      ChangedValue: ({ target, place, label, value, whole, seen, run, save }) => {
        const slot = slotOf(target, place);
        const entry = entries.get(slot) ?? fresh(target, place, label);
        return follow(
          slot,
          { ...entry, label, run, save, refused: null, resumed: false },
          ValueWrites.change(entry.writes, { value, cell: whole }, seen),
        );
      },
      AskedRun: ({ target, label, cells }) => {
        const asked = asks({ target, label, cells, document: null, after: null });
        return go({ entries, following: [...following, ...asked] }).run(
          ...asked.map(settle),
        );
      },
      AskedSave: ({ target, label, document }) => {
        const asked = asks({ target, label, cells: [], document, after: null });
        return go({ entries, following: [...following, ...asked] }).run(
          ...asked.map(settle),
        );
      },
      WroteCell: ({ target, cell, whole, base, revision }) => {
        const place: Place = { _tag: "Cell", cell };
        const slot = slotOf(target, place);
        const entry = entries.get(slot) ?? fresh(target, place, cell);
        const value: Change = { value: null, cell: whole };
        const sending = { ...entry.writes, sending: { value, base } };
        return follow(slot, entry, ValueWrites.succeeded(sending, { value, revision }));
      },
      LetGo: ({ target, place }) => {
        const slot = slotOf(target, place);
        const entry = entries.get(slot);
        return entry === undefined
          ? $.model
          : go(withEntry(slot, { ...entry, refused: null }));
      },
      StoppedRuntime: ({ target: { host, notebook } }) => {
        const stops = ({ target }: { readonly target: Notebook.Target }) =>
          target.host === host && target.notebook === notebook;
        return go({
          entries: new Map(
            [...entries].map(([slot, entry]) => [
              slot,
              stops(entry) ? { ...entry, run: false } : entry,
            ]),
          ),
          following: following.map((follow) =>
            stops(follow) ? { ...follow, cells: [] } : follow,
          ),
        });
      },
      Loaded: ({ late }) => $.send(ToastProvider, tooLate(late)),
      SucceededWrite: ({ slot, key, accepted }) => {
        const entry = entries.get(slot);
        const sending = entry?.writes.sending ?? null;
        if (entry === undefined || sending === null || entry.key !== key) {
          return $.model;
        }
        const { target, place, label, writes } = entry;
        const cell = cellOf(place) ?? "";
        const revision = Notebook.revisionOf(accepted, cell);
        const document = entry.save ? accepted.document : null;
        if (revision === undefined) {
          return follow(
            slot,
            entry,
            { state: ValueWrites.failed(writes), write: null },
            asks({ target, label, cells: [], document, after: null }),
          );
        }
        const { etag, version } = revision;
        const step = ValueWrites.succeeded(writes, {
          value: sending.value,
          revision: { name: etag, version },
        });
        const isCode = place._tag === "Code";
        const next = follow(
          slot,
          entry,
          step,
          // A value someone moved past is neither run nor saved.
          step.write === null
            ? asks({
                target,
                label,
                cells: entry.run ? [{ id: cell, etag }] : [],
                document,
                after: { cell, version, code: isCode },
              })
            : [],
        );
        // Nobody types into a cell whose code is out, so its draft is what was sent.
        return isCode
          ? next.send(
              Drafts.Drafts,
              Drafts.DraftsMessage.DroppedDrafts({ target, cells: [cell] }),
            )
          : next;
      },
      SucceededCommit: ({ slot, key, binding }) => {
        const entry = entries.get(slot);
        return entry === undefined || entry.key !== key
          ? $.model
          : follow(
              slot,
              { ...entry, binding },
              ValueWrites.succeeded(entry.writes, {
                value: { value: binding.value, cell: null },
                revision: { name: String(binding.revision), version: binding.revision },
              }),
            );
      },
      FailedChange: ({ slot, key, error }) => {
        const entry = entries.get(slot);
        const sending = entry?.writes.sending ?? null;
        if (entry === undefined || sending === null || entry.key !== key) {
          return $.model;
        }
        const { target, place, writes } = entry;
        const stale = error.status === 412;
        const isCode = place._tag === "Code";
        const step = follow(
          slot,
          {
            ...entry,
            binding: error.binding ?? entry.binding,
            retired:
              error.binding === null ||
              (error.binding !== undefined &&
                place._tag === "Binding" &&
                error.binding.runtime_id !== place.runtime),
            refused: isCode
              ? null
              : {
                  value: (writes.next ?? sending).value.value,
                  stale,
                  message: error.detail ?? error.title,
                },
          },
          { state: ValueWrites.failed(writes), write: null },
        );
        // A control says so itself, unless its page is gone.
        const told =
          isCode || entry.resumed
            ? step.send(ToastProvider, notice(failure(error)))
            : step;
        const cell = cellOf(place) ?? "";
        const draft = isCode ? Drafts.of($.reads.drafts, target).get(cell) : undefined;
        // Rebased on the cell as the host has it now, the draft replaces that revision
        // when it runs again, and says so until then.
        return draft === undefined || !stale
          ? told
          : told.send(
              Drafts.Drafts,
              Drafts.DraftsMessage.KeptDraft({
                target,
                cell,
                draft: { ...draft, ...DraftEdits.refused(draft, error.current) },
              }),
            );
      },
      Settled: ({ key, settled: { run, save } }) => {
        const follow = following.find((each) => each.key === key);
        if (follow === undefined) {
          return $.model;
        }
        const { target, document, after } = follow;
        // The page replaced the revision itself, and runs the later one in its place.
        const replaced =
          run?.status === 412 &&
          after !== null &&
          inCell($.model, target, after.cell).some(
            (entry) =>
              isOut(entry) ||
              (entry.writes.taken?.revision.version ?? 0) > after.version,
          );
        const step = go({
          entries,
          following: following.filter((each) => each.key !== key),
        });
        const told =
          run === null || replaced
            ? step
            : step.send(ToastProvider, notice(failure(run)));
        return save === null || document === null || overtaken(save)
          ? told
          : told.send(SaveDecisionProvider, decide(target, document, save));
      },
      Kept: ({ kept: taken }) => $.evolve({ kept: taken }),
    });
  },
  subscriptions: ({ model }) => [!model.kept && !isIdle(model) && askBeforeUnload],
});

/** A cell's code as the page changed it, until the stream shows it. */
export interface Submission {
  /** `Sending` until the host has it, and for typed code until its run is admitted. */
  readonly _tag: "Sending" | "Accepted";
  readonly code: string;
  /** Whether someone typed it, rather than set a value or a name. */
  readonly typed: boolean;
}

/** The page's last revision of a cell, or null before it wrote one. */
const lastOf = (work: Work, target: Notebook.Target, cell: string) =>
  inCell(work, target, cell).reduce<Entry | null>(
    (last, entry) =>
      (entry.writes.taken?.revision.version ?? 0) >
      (last?.writes.taken?.revision.version ?? 0)
        ? entry
        : last,
    null,
  );

const isSettling = ({ following }: Work, target: Notebook.Target, cell: string) =>
  following.some(
    ({ after, target: { host, notebook } }) =>
      after?.code === true &&
      after.cell === cell &&
      host === target.host &&
      notebook === target.notebook,
  );

/** Whether a change of the cell is on its way, so that its code has to wait. */
export const isSending = (work: Work, target: Notebook.Target, cell: string) =>
  inCell(work, target, cell).some(isOut) || isSettling(work, target, cell);

/** What the page did to a cell's code that the stream does not show yet. */
export const submissionOf = (
  work: Work,
  target: Notebook.Target,
  cell: Snapshot.Cell,
): Submission | undefined => {
  // Every cell asks on every keystroke, and mostly nothing is on its way.
  if (work.entries.size === 0) {
    return undefined;
  }
  const code = at(work, target, { _tag: "Code", cell: cell.id })?.writes.sending;
  if (code?.value.cell !== undefined && code.value.cell !== null) {
    return { _tag: "Sending", code: code.value.cell.code, typed: true };
  }
  const last = lastOf(work, target, cell.id);
  const taken = last?.writes.taken?.value.cell;
  if (last === null || taken === undefined || taken === null) {
    return undefined;
  }
  const typed = last.place._tag === "Code";
  return typed && isSettling(work, target, cell.id)
    ? { _tag: "Sending", code: taken.code, typed }
    : (last.writes.taken?.revision.version ?? 0) > cell.version
      ? { _tag: "Accepted", code: taken.code, typed }
      : undefined;
};

/** A cell as the page knows it: as the stream shows it, or as the page wrote it since. */
export const known = (
  work: Work,
  target: Notebook.Target,
  cell: Snapshot.Cell,
): Snapshot.Cell => {
  const taken = lastOf(work, target, cell.id)?.writes.taken;
  return taken === undefined ||
    taken === null ||
    taken.value.cell === null ||
    taken.revision.version <= cell.version
    ? cell
    : {
        ...cell,
        ...taken.value.cell,
        etag: taken.revision.name,
        version: taken.revision.version,
      };
};

/** The changes made at a place. */
export const at = (work: Work, target: Notebook.Target, place: Place) =>
  work.entries.get(slotOf(target, place));

/**
 * Whether a control has to wait for another place in its cell: the page does not show yet
 * what was written there, and a value from here would take it back.
 */
export const waits = (
  work: Work,
  target: Notebook.Target,
  place: Place,
  cell: Snapshot.Cell,
) =>
  inCell(work, target, cell.id).some(
    (entry) =>
      slotOf(target, entry.place) !== slotOf(target, place) &&
      (isOut(entry) || (entry.writes.taken?.revision.version ?? 0) > cell.version),
  );

/** Whether a run someone asked for is on its way in the notebook. */
export const isRunning = ({ following }: Work, { host, notebook }: Notebook.Target) =>
  following.some(
    ({ target, cells }) =>
      cells.length > 0 && target.host === host && target.notebook === notebook,
  );
