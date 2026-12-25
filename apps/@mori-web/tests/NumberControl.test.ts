import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  NumberControl,
  NumberControlEvents,
  NumberField,
  parse,
} from "../src/components/NumberControl.ts";

const props = {
  label: "growth",
  value: 0.06,
  step: 0.0006,
  seen: { name: "etag-1", version: 1 },
  disabled: false,
  pending: false,
};

describe("NumberControl", () => {
  it.effect("shows and announces the value's own decimal digits", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(NumberControl, props);
      const field = HtmlLocator.role("spinbutton", { name: "growth" });
      scene
        .expectMount(NumberField(props))
        .expect(field)
        .toHaveValue("0.06")
        .expect(field)
        .toHaveAttributes({
          "aria-valuenow": "0.06",
          "aria-valuetext": "0.06",
          "aria-valuemin": false,
          "aria-valuemax": false,
        });
    }),
  );

  it.effect("announces the bounds of a ranged binding", () =>
    Effect.gen(function* () {
      const ranged = {
        ...props,
        label: "churn",
        value: 0.03,
        step: 0.0025,
        min: 0,
        max: 0.12,
      };
      const scene = yield* HtmlScene.make(NumberControl, ranged);
      scene
        .expectMount(NumberField(ranged))
        .expect(HtmlLocator.role("spinbutton", { name: "churn" }))
        .toHaveAttributes({
          "aria-valuetext": "0.03",
          "aria-valuemin": "0",
          "aria-valuemax": "0.12",
        });
    }),
  );

  it.effect("says why the typed text is no value until it is gone", () =>
    Effect.gen(function* () {
      const reason = "Enter a number from 0 to 0.12.";
      const scene = yield* HtmlScene.make(NumberControl, props);
      const field = HtmlLocator.role("spinbutton", { name: "growth" });
      scene
        .expect(field)
        .toHaveAttributes({ "aria-invalid": false })
        .mounted(NumberField, NumberControlEvents.Refused({ reason }))
        .emitted(NumberControlEvents.Refused({ reason }))
        .expect(field)
        .toHaveAttributes({
          "aria-invalid": "true",
          "aria-description": `${reason} Press Escape to return to 0.06.`,
        })
        .mounted(NumberField, NumberControlEvents.Refused({ reason: null }))
        .emitted(NumberControlEvents.Refused({ reason: null }))
        .expect(field)
        .toHaveAttributes({ "aria-invalid": false });
    }),
  );

  it("reads typed decimals exactly and rejects values off the grid", () => {
    const grid = { step: 0.0025, min: 0, max: 0.12 };
    assert.strictEqual(parse("0.0625", grid), 0.0625);
    assert.strictEqual(parse(" 0,07 ", { step: 0.01 }), 0.07);
    assert.strictEqual(parse("1e-3", { step: 0.001 }), 0.001);
    assert.strictEqual(
      parse("0.061", grid),
      "Enter a value in steps of 0.0025 from 0.",
    );
    for (const text of ["0.13", "-0.01", "5", "Infinity", "0x10", ""]) {
      assert.strictEqual(parse(text, grid), "Enter a number from 0 to 0.12.");
    }
    assert.strictEqual(parse("abc", { step: 1 }), "Enter a number.");
    assert.strictEqual(parse("-3", { step: 1, min: 0 }), "Enter 0 or more.");
    const literal = { kind: "number", value: 13, integer: true } as const;
    assert.strictEqual(parse("3.125", { step: 1, literal }), 3.125);
    assert.strictEqual(parse("9007199254740991", { step: 1, literal }), 2 ** 53 - 1);
    assert.strictEqual(
      parse("9007199254740993", { step: 1, literal }),
      "This value does not fit the literal.",
    );
  });
});
