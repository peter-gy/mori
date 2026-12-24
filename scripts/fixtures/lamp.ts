/**
 * A lamp that lights only while plugged in, which `Lamp.tla.ts` models.
 *
 * @module
 */

/** Makes a lamp that is unplugged and off. */
export const make = () => {
  let plugged = false;
  let on = false;

  const plug = () => {
    plugged = true;
  };

  const unplug = () => {
    plugged = false;
    on = false;
  };

  const press = () => {
    if (plugged) {
      on = true;
    }
  };

  return { plug, unplug, press, isOn: () => on };
};
