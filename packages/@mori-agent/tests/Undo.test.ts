/** What an undo cannot put back. */
import { expect, it } from "@effect/vitest";
import * as Undo from "../src/Undo.ts";

it("names a secret the host masks in place of sending the mask back", () => {
  const before = {
    ai: {
      open_ai: { api_key: "********", model: "small" },
      custom: { x: ["********"] },
    },
  };
  expect(
    Undo.configuration(before, [
      ["ai", "open_ai", "api_key"],
      ["ai", "open_ai", "model"],
      ["ai", "custom"],
      ["display", "theme"],
    ]),
  ).toEqual({
    undo: {
      set: [{ path: ["ai", "open_ai", "model"], value: "small" }],
      unset: [["display", "theme"]],
    },
    lost: ["ai.open_ai.api_key", "ai.custom"],
  });
});
