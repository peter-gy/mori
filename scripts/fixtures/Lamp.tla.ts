/**
 * The lamp in `lamp.ts`, which `verify.integration.test.ts` checks as it is and with
 * one fault at a time.
 *
 * @covers scripts/fixtures/lamp.ts#unplug d4edf1ccc649d792
 * @covers scripts/fixtures/lamp.ts#make.press 75b3cd56ff78828e
 * @bounds one lamp, plugged in and out any number of times
 * @omits the bulb, which never wears out here
 * @mutation staysLit onlyLitWhilePlugged unplugging turns the lamp off
 * @mutation losesPress lightsUp a press reaches the lamp
 * @mutation toggles litUntilUnplugged a second press leaves the lamp on
 * @mutation jams deadlock a lit lamp can be unplugged
 * @finding replugs litUntilUnplugged plugging it in again cuts the power for a moment
 * @module
 */
const variant = "none" as
  | "none"
  | "staysLit"
  | "losesPress"
  | "toggles"
  | "jams"
  | "replugs";
let plugged = false;
let on = false;

/** @fair */
export const plug = () => {
  if (plugged && variant !== "replugs") {
    return;
  }
  plugged = true;
  if (variant === "replugs") {
    on = false;
  }
};

export const unplug = () => {
  if (variant === "jams" && on) {
    return;
  }
  plugged = false;
  if (variant !== "staysLit") {
    on = false;
  }
};

/** @strongFair */
export const press = () => {
  if (!plugged || variant === "losesPress" || (on && variant !== "toggles")) {
    return;
  }
  on = !on;
};

export const onlyLitWhilePlugged = () => !on || plugged;

/** @eventually */
export const lightsUp = () => on;

/** @always */
export const litUntilUnplugged = (before: { on: boolean }) =>
  !before.on || on || !plugged;
