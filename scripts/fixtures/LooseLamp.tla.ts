/**
 * The lamp of `Lamp.tla.ts` with unplugging that leaves it on, which
 * `verify.integration.test.ts` checks fails.
 *
 * @module
 */
let plugged = false;
let on = false;

export const plug = () => {
  plugged = true;
};

export const unplug = () => {
  plugged = false;
};

export const press = () => {
  if (!plugged) {
    return;
  }
  on = !on;
};

export const onlyLitWhilePlugged = () => !on || plugged;
