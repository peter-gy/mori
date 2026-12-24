/**
 * The ids an agent names hosts by, while hosts that share a name start and stop between
 * its calls.
 *
 * The agent learns ids from a look, and uses them in later calls, after any number of
 * other looks. A look sees the hosts running at that moment, and gives a host the id it
 * had at the last one. A host that starts again after it stopped is a new one, since it
 * listens on another port.
 *
 * `assign` and `addressed` are the shipped functions.
 *
 * @covers packages/@mori-agent/src/internal/names.ts abc30f822e60cd68
 * @covers packages/@mori-agent/src/Hosts.ts#make.identified 6d74d2bb87d22090
 * @covers packages/@mori-agent/src/Hosts.ts#make.host 8b3d7bc04a5b497d
 * @bounds three hosts of one name, each of which runs once
 * @omits hosts with other names, which never share an id, and a host that takes the place
 *   of the only one while no look sees either, which nobody could tell from a restart
 * @mutation numbersByUrl idStaysWithItsHost A host keeps the id of the last look, whatever starts beside it.
 * @mutation takesTheFreeName idStaysWithItsHost A host keeps its longer id when the one it was told apart from stops.
 * @mutation ignoresOthers idsAreUnique Hosts that share a name are told apart.
 * @mutation dropsAddress hostAnswersToItsAddress A host is found by its name and port, however this process names it.
 * @module
 */
import { addressed, assign } from "../src/internal/names.ts";

const variant = "none" as
  | "none"
  | "numbersByUrl"
  | "takesTheFreeName"
  | "ignoresOthers"
  | "dropsAddress";

type Port = "4000" | "5000" | "6000";
const ports: ReadonlyArray<Port> = ["4000", "5000", "6000"];
const name = "mori-js";

let up: ReadonlyArray<Port> = [];
let stopped: ReadonlyArray<Port> = [];
/** The hosts and ids of the last look, in URL order. */
let looked: ReadonlyArray<Port> = [];
let ids: ReadonlyArray<string> = [];
let hasMoved = false;

export const starts = (port: Port) => {
  if (up.includes(port) || stopped.includes(port)) {
    return;
  }
  up = ports.filter((each) => each === port || up.includes(each));
};

export const stopsRunning = (port: Port) => {
  if (!up.includes(port)) {
    return;
  }
  up = up.filter((each) => each !== port);
  stopped = ports.filter((each) => each === port || stopped.includes(each));
};

const running = (port: Port) => ({ name, url: port, port });

const named = (): ReadonlyArray<string> => {
  if (variant === "numbersByUrl") {
    return up.map((port, index) => (index === 0 ? name : addressed(running(port))));
  }
  if (variant === "ignoresOthers") {
    return up.map(() => name);
  }
  const isAlone = variant === "takesTheFreeName" && up.length === 1;
  return assign(
    up.map(running),
    new Map(isAlone ? [] : looked.map((port, index) => [port, ids[index] ?? ""])),
  );
};

// hosts: `find`, then `identified`.
export const looks = () => {
  const next = named();
  const changed = up.join() !== looked.join() || next.join() !== ids.join();
  if (!changed) {
    return;
  }
  hasMoved =
    hasMoved ||
    up.some((port, index) => {
      const before = looked.indexOf(port);
      return before >= 0 && ids[before] !== next[index];
    });
  looked = up;
  ids = next;
};

/** The host that `reference` means after the last look, as `host` finds it. */
const found = (reference: string) =>
  looked.find((_, index) => ids[index] === reference) ??
  (variant === "dropsAddress"
    ? undefined
    : looked.find((port) => addressed(running(port)) === reference));

// Rules

/**
 * A host has one id for as long as it runs. An id therefore never passes to a host that
 * ran beside the one it named, since that one had an id of its own.
 */
export const idStaysWithItsHost = () => !hasMoved;

/** No two hosts have the same id. */
export const idsAreUnique = () => new Set(ids).size === ids.length;

/** A host answers to its name and port, by which another process may know it. */
export const hostAnswersToItsAddress = () =>
  looked.every((port) => found(addressed(running(port))) === port);

export const stops = () => {
  if (up.length === 0 && stopped.length === ports.length && looked.length === 0) {
    process.exit();
  }
};
