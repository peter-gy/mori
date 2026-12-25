/**
 * What a tab keeps in the browser's session storage, which outlives a reload and a crash
 * of the page and ends with the tab.
 *
 * @module
 */
import { Context, Effect, Option, Schema } from "effect";

/** As much of a browser's `Storage` as the app uses. */
export type WebStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The tab's session storage, or undefined outside a browser and where it is blocked. */
export const TabStorage = Context.Reference<WebStorage | undefined>(
  "@mori/view/TabStorage",
  {
    defaultValue: () => {
      try {
        return "document" in globalThis ? globalThis.sessionStorage : undefined;
      } catch {
        return undefined;
      }
    },
  },
);

/** One value the tab keeps. */
export interface Slot<A> {
  /** The value, or undefined when there is none that still reads. */
  readonly read: Effect.Effect<A | undefined>;
  /** Keeps the value, or none for undefined, and answers whether the browser took it. */
  readonly write: (value: A | undefined) => Effect.Effect<boolean>;
}

/**
 * A prop that reads what the tab keeps, for a provider to start from.
 *
 * A provider can start more than once in a page, and what an earlier one stored since is
 * newer than any value read as the page loaded.
 */
export const Reader = <A>() =>
  Schema.declare((value: unknown): value is () => A => typeof value === "function");

/** The value of `schema` the tab keeps under `key`. */
export const slot = <A, I>(key: string, schema: Schema.Codec<A, I>): Slot<A> => {
  const json = Schema.fromJsonString(Schema.toCodecJson(schema));
  const decode = Schema.decodeUnknownOption(json);
  const encode = Schema.encodeSync(json);

  return {
    read: Effect.map(TabStorage, (storage) => {
      try {
        return Option.getOrUndefined(decode(storage?.getItem(key)));
      } catch {
        return undefined;
      }
    }),
    write: (value) =>
      Effect.map(TabStorage, (storage) => {
        try {
          if (value === undefined) {
            storage?.removeItem(key);
          } else {
            storage?.setItem(key, encode(value));
          }
          return value === undefined || storage !== undefined;
        } catch {
          return false;
        }
      }),
  };
};
