/**
 * What a tab keeps of its unsent work, by the key of each part in the tab's storage.
 *
 * The parts' own modules read and write them. The app asks {@link hasWork} first, so a
 * launcher without unsent work loads none of those modules.
 *
 * @module
 */
import { TabStorage } from "@mori/view/TabStorage";
import { Effect } from "effect";

/** The storage keys of code, requests on their way, and canvas changes. */
export const keys = {
  drafts: "mori-web-drafts",
  sent: "mori-web-sent",
  canvas: "mori-web-canvas",
} as const;

/** Whether the tab kept work that still has to go somewhere. */
export const hasWork = Effect.map(TabStorage, (storage) => {
  try {
    return Object.values(keys).some((key) => (storage?.getItem(key) ?? null) !== null);
  } catch {
    return false;
  }
});
