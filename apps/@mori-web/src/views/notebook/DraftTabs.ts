/**
 * Where a tab keeps its drafts, and how another tab gets them once it closed.
 *
 * A tab keeps its drafts twice. The session storage is the tab's own and brings them back
 * after a reload. A record in the local storage, under an id of the tab, outlives it. An
 * open tab holds a Web Lock on its id, so a record whose lock is free belongs to a tab
 * that closed or crashed. The first tab that opens one of its notebooks takes the
 * notebook's drafts over: under that lock, and in one step, it writes them into its own
 * record and removes them from the closed tab's. A record that nobody opened for thirty
 * days is dropped.
 *
 * A browser without Web Locks, as on a page served over plain HTTP from another machine,
 * keeps no record, since nothing would tell an open tab from a closed one.
 *
 * @module
 */
import * as Gateway from "@mori/view/Gateway";
import * as TabStorage from "@mori/view/TabStorage";
import { Clock, Context, Effect, Fiber, Layer, Option, Schema } from "effect";
import { Offer, Stored, none } from "./Draft.ts";

/** The storage every tab shares, or undefined where it is blocked. */
export const SharedStorage = Context.Reference<Storage | undefined>(
  "web/notebook/SharedStorage",
  {
    defaultValue: () => {
      try {
        return "document" in globalThis ? globalThis.localStorage : undefined;
      } catch {
        return undefined;
      }
    },
  },
);

/** The browser's lock manager, or undefined where the page may not use it. */
export const Locks = Context.Reference<Pick<LockManager, "request"> | undefined>(
  "web/notebook/Locks",
  {
    defaultValue: () =>
      "document" in globalThis ? globalThis.navigator.locks : undefined,
  },
);

/** The tab's drafts across a reload. */
const session = TabStorage.slot("mori-web-drafts", Stored);

/** The drafts the tab stored before the page loaded. */
export const stored = Effect.map(session.read, (drafts) => drafts ?? none);

const idKey = "mori-web-tab";
const prefix = "mori-web-drafts:";
/** The lock of the page that looks through what closed tabs left. */
const turn = "mori-web-taking";
const lockOf = (id: string) => `mori-web-tab:${id}`;

/** What a tab leaves behind when it closes. */
const Left = Schema.Struct({
  /** When the tab last changed it, in epoch milliseconds. */
  at: Schema.Number,
  drafts: Stored,
  /** Drafts it had taken over and nobody has dealt with. */
  offers: Schema.Array(Offer),
});
type Left = typeof Left.Type;
const LeftJson = Schema.fromJsonString(Schema.toCodecJson(Left));
const decode = Schema.decodeUnknownOption(LeftJson);
const encode = Schema.encodeSync(LeftJson);

/** How long a closed tab's drafts wait for someone, in milliseconds. */
const lifetime = 30 * 24 * 3_600_000;

/** How long a page waits for its tab's lock, in milliseconds, which the page before it may still hold. */
const handover = 2000;

interface Split {
  readonly offers: ReadonlyArray<Offer>;
  readonly rest: Left;
}

/** Splits what a tab left into the offers for `places` and the rest. */
const split = ({ drafts, offers, at }: Left, places: ReadonlySet<string>): Split => ({
  offers: [
    ...[...drafts.notebooks].flatMap(([place, cells]) =>
      places.has(place)
        ? [...cells].map(([cell, draft]) => ({
            id: Gateway.randomId(),
            place,
            cell,
            draft,
          }))
        : [],
    ),
    ...offers.filter(({ place }) => places.has(place)),
  ],
  rest: {
    at,
    drafts: {
      sources: drafts.sources,
      notebooks: new Map([...drafts.notebooks].filter(([place]) => !places.has(place))),
    },
    offers: offers.filter(({ place }) => !places.has(place)),
  },
});

const isEmpty = ({ drafts, offers }: Left) =>
  drafts.notebooks.size === 0 && offers.length === 0;

/** Keeps this tab's drafts, and takes over those of closed ones. */
export class DraftTabs extends Context.Service<
  DraftTabs,
  {
    /** Keeps the tab's drafts, and answers whether they outlive it. */
    readonly keep: (drafts: Stored) => Effect.Effect<boolean>;
    /** Takes over what closed tabs left at `places`, and lists what this one offers there. */
    readonly take: (
      places: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<Offer>>;
    /** Drops offers someone dealt with. */
    readonly settle: (ids: ReadonlyArray<string>) => Effect.Effect<void>;
  }
>()("web/notebook/DraftTabs") {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      const tab = yield* TabStorage.TabStorage;
      const shared = yield* SharedStorage;
      const locks = yield* Locks;
      const released = Promise.withResolvers<void>();
      yield* Effect.addFinalizer(() => Effect.sync(() => released.resolve()));

      let drafts = yield* stored;
      let offers: ReadonlyArray<Offer> = [];
      /** The tab's id once it holds the lock on it. */
      let own: string | undefined;

      const put = (id: string, left: Left) => {
        try {
          if (isEmpty(left)) {
            shared?.removeItem(prefix + id);
          } else {
            shared?.setItem(prefix + id, encode(left));
          }
          return true;
        } catch {
          return false;
        }
      };
      const write = (at: number) =>
        own !== undefined && put(own, { at, drafts, offers });

      /** Holds the lock on a tab's id until the page goes. Answers false without it. */
      const hold = (id: string, options: LockOptions = {}) =>
        Effect.callback<boolean>((resume) => {
          const asked = locks?.request(lockOf(id), options, () => {
            resume(Effect.succeed(true));
            return released.promise;
          });
          asked?.catch(() => resume(Effect.succeed(false)));
        });

      const claim = Effect.gen(function* () {
        if (locks === undefined || shared === undefined) {
          return;
        }
        let id: string | null = null;
        try {
          id = tab?.getItem(idKey) ?? null;
        } catch {
          // A blocked storage gives the page a new id.
        }
        // A duplicated tab copies the id of one that stays open, and gets its own.
        const kept =
          id !== null && (yield* hold(id, { signal: AbortSignal.timeout(handover) }));
        const chosen = kept && id !== null ? id : Gateway.randomId();
        if (!kept) {
          yield* hold(chosen);
        }
        try {
          tab?.setItem(idKey, chosen);
        } catch {
          // Without it, a reload leaves the record to the next tab.
        }
        ({ offers } = Option.getOrElse(decode(shared.getItem(prefix + chosen)), () => ({
          offers: [],
        })));
        own = chosen;
        write(yield* Clock.currentTimeMillis);
      });
      const claiming = yield* Effect.forkScoped(Effect.exit(claim));

      /** Whether this tab has `offer`, which a crash can leave in two records. */
      const known = (offer: Offer) =>
        offers.some(
          ({ id, place, cell, draft }) =>
            id === offer.id ||
            (place === offer.place &&
              cell === offer.cell &&
              draft.code === offer.draft.code),
        ) ||
        [...(drafts.notebooks.get(offer.place)?.values() ?? [])].some(
          ({ code }) => code === offer.draft.code,
        );

      /** Moves what a closed tab left at `places` into this tab's record. */
      const takeOver = (id: string, places: ReadonlySet<string>, now: number) => {
        const left = Option.getOrUndefined(decode(shared?.getItem(prefix + id)));
        if (left === undefined || now - left.at > lifetime) {
          shared?.removeItem(prefix + id);
          return;
        }
        const found = split(left, places);
        if (found.offers.length === 0) {
          return;
        }
        const before = offers;
        offers = [...offers, ...found.offers.filter((offer) => !known(offer))];
        if (write(now)) {
          put(id, found.rest);
        } else {
          offers = before;
        }
      };

      /** The ids of the tabs that have a record, apart from this one. */
      const others = () =>
        Array.from({ length: shared?.length ?? 0 }, (_, index) =>
          shared?.key(index),
        ).flatMap((key) =>
          key?.startsWith(prefix) === true && key !== `${prefix}${own}`
            ? [key.slice(prefix.length)]
            : [],
        );

      /**
       * Takes over from every closed tab, one page after another. A page that looked while
       * another one reads a closed tab's record would take that tab for an open one.
       */
      const takeAll = async (places: ReadonlySet<string>, now: number) => {
        await locks?.request(turn, {}, async () => {
          for (const id of others()) {
            await locks.request(lockOf(id), { ifAvailable: true }, (lock) => {
              if (lock !== null) {
                takeOver(id, places, now);
              }
            });
          }
        });
      };

      return {
        keep: (next) =>
          Effect.gen(function* () {
            drafts = next;
            const kept = yield* session.write(
              next.notebooks.size === 0 ? undefined : next,
            );
            // Until the page holds its lock, nothing of it outlives the tab.
            yield* Fiber.await(claiming);
            return write(yield* Clock.currentTimeMillis) && kept;
          }).pipe(Effect.provideService(TabStorage.TabStorage, tab)),
        take: Effect.fnUntraced(function* (asked) {
          yield* Fiber.await(claiming);
          const places = new Set(asked);
          const now = yield* Clock.currentTimeMillis;
          if (own !== undefined) {
            yield* Effect.promise(() => takeAll(places, now));
          }
          return offers.filter(({ place }) => places.has(place));
        }),
        settle: (ids) =>
          Effect.map(Clock.currentTimeMillis, (now) => {
            offers = offers.filter(({ id }) => !ids.includes(id));
            write(now);
          }),
      };
    }),
  );
}
