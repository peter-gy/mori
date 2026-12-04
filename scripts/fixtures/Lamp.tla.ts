/**
 * A lamp that turns on only while plugged in, which `verify.integration.test.ts`
 * checks passes.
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
  on = false;
};

export const press = () => {
  if (!plugged) {
    return;
  }
  on = !on;
};

export const onlyLitWhilePlugged = () => !on || plugged;
