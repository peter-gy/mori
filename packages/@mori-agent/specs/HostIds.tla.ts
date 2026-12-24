/**
 * The ids an agent names hosts by, while hosts that share a name start and stop between
 * its calls, and what a call by such an id reaches.
 *
 * `mori mcp` is one process that keeps the ids of its last look. Every `mori agent` call
 * is a new one, which names the hosts it finds afresh. What an agent met under an id is
 * recorded either way, for its session or its `--name`. A host that starts at the port of
 * one that stopped looks the same but for its project.
 *
 * `assign`, `addressed` and `isStranger` are the shipped functions.
 *
 * @covers packages/@mori-agent/src/internal/names.ts 2b5d2464c3cbee66
 * @covers packages/@mori-agent/src/Hosts.ts#make.identified 6d74d2bb87d22090
 * @covers packages/@mori-agent/src/Hosts.ts#make.host 8b3d7bc04a5b497d
 * @covers packages/@mori-agent/src/Hosts.ts#hostNamed 62ff7f72fa3be9c3
 * @covers packages/@mori-agent/src/Handlers.ts#recognized f369180c32d1c0d7
 * @bounds two projects, each served once at either of two ports, and one agent that
 *   calls a host by its plain name or by one of the ports
 * @omits hosts with other names, which never share an id, and hosts without a project
 *   directory, which nothing tells apart
 * @mutation numbersByUrl idStaysWithItsHost a process that goes on keeps the ids of its last look, whatever starts beside a host
 * @mutation takesTheFreeName idStaysWithItsHost a host keeps its longer id when the one it was told apart from stops
 * @mutation ignoresOthers idsAreUnique hosts that share a name are told apart
 * @mutation dropsAddress hostAnswersToItsAddress a host is found by its name and port, however this process names it
 * @mutation trustsTheName reachesTheProjectItMet a call refuses a host of another project than the one the agent met under the id
 * @finding recordsNothing reachesTheProjectItMet a mori agent call without a name, and a client without a session, leave nothing to compare with, so their reply says which host and path they reached
 * @module
 */
import { addressed, assign, isStranger } from "../src/internal/names.ts";

const variant = "none" as
  | "none"
  | "numbersByUrl"
  | "takesTheFreeName"
  | "ignoresOthers"
  | "dropsAddress"
  | "trustsTheName"
  | "recordsNothing";

type Port = "4000" | "5000";
type Root = "a" | "b";
/** A host as `<project>:<port>`. */
type Host = "a:4000" | "a:5000" | "b:4000" | "b:5000";
type Id = "mori-js" | "mori-js-4000";

const name = "mori-js";
const portOf = (host: string) => host.split(":")[1] ?? "";
const rootOf = (host: string) => host.split(":")[0] ?? "";
const running = (host: string) => ({ name, url: portOf(host), port: portOf(host) });

/** Whether one process makes every call, or a new one each. */
let clients: "undecided" | "lasting" | "fresh" = "undecided";

/** The hosts running now, in URL order, and the ones that ran. */
let up: ReadonlyArray<string> = [];
let served: ReadonlyArray<string> = [];
/** The hosts and ids of the last look. */
let looked: ReadonlyArray<string> = [];
let ids: ReadonlyArray<string> = [];
/** The project recorded for each id, and the one the agent was really shown. */
interface Met {
  readonly plain: string;
  readonly low: string;
}
let recorded: Met = { plain: "", low: "" };
let shown: Met = { plain: "", low: "" };

let hasMoved = false;
let reachedAnother = false;

const isLasting = () => clients === "lasting";

/** What is kept under each id the agent calls a host by. */
const metAs = (met: Met, id: string) => (id === "mori-js" ? met.plain : met.low);
const put = (met: Met, id: string, root: string): Met =>
  id === "mori-js"
    ? { ...met, plain: root }
    : id === "mori-js-4000"
      ? { ...met, low: root }
      : met;

export const begins = (kind: "lasting" | "fresh") => {
  if (clients === "undecided") {
    clients = kind;
  }
};

export const starts = (host: Host) => {
  if (
    clients === "undecided" ||
    served.includes(host) ||
    up.some((each) => portOf(each) === portOf(host))
  ) {
    return;
  }
  // A project is served by one host at a time.
  if (up.some((each) => rootOf(each) === rootOf(host))) {
    return;
  }
  served = [...served, host].sort();
  up = [...up, host].sort((one, other) => (portOf(one) < portOf(other) ? -1 : 1));
};

export const stopsRunning = (port: Port) => {
  if (up.some((host) => portOf(host) === port)) {
    up = up.filter((host) => portOf(host) !== port);
  }
};

const named = (): ReadonlyArray<string> => {
  if (variant === "numbersByUrl") {
    return up.map((host, index) => (index === 0 ? name : addressed(running(host))));
  }
  if (variant === "ignoresOthers") {
    return up.map(() => name);
  }
  const isAlone = variant === "takesTheFreeName" && up.length === 1;
  return assign(
    up.map(running),
    new Map(
      isAlone || !isLasting()
        ? []
        : looked.map((host, index) => [portOf(host), ids[index] ?? ""]),
    ),
  );
};

/** hosts: `find`, then `identified`. */
const look = () => {
  const next = named();
  hasMoved =
    hasMoved ||
    (isLasting() &&
      up.some((host, index) => {
        const before = looked.indexOf(host);
        return before >= 0 && ids[before] !== next[index];
      }));
  looked = up;
  ids = next;
};

/** hostNamed: the host that `id` means after the last look. */
const found = (id: string) =>
  looked.find((_, index) => ids[index] === id) ??
  (variant === "dropsAddress"
    ? undefined
    : looked.find((host) => addressed(running(host)) === id));

// The look every two seconds of `mori mcp`.
export const looks = () => {
  if (isLasting() && up.join() !== looked.join()) {
    look();
  }
};

// catalog: the agent sees every host with its project.
export const showsCatalog = () => {
  look();
  for (const [index, host] of looked.entries()) {
    const id = ids[index] ?? "";
    shown = put(shown, id, rootOf(host));
    if (variant !== "recordsNothing") {
      recorded = put(recorded, id, rootOf(host));
    }
  }
};

// Any other call: `host`, then `recognized`, then a request to the host.
export const calls = (id: Id) => {
  if (!isLasting() || found(id) === undefined) {
    look();
  }
  const host = found(id);
  if (host === undefined || !up.includes(host)) {
    return;
  }
  const root = rootOf(host);
  const met = metAs(recorded, id);
  if (met !== "" && isStranger([met], [root]) && variant !== "trustsTheName") {
    return;
  }
  const meant = metAs(shown, id);
  reachedAnother = reachedAnother || (meant !== "" && meant !== root);
  shown = put(shown, id, root);
  if (variant !== "recordsNothing") {
    recorded = put(recorded, id, root);
  }
};

// Rules

/**
 * A process that goes on gives a host one id for as long as it runs. The id therefore
 * never passes to a host that ran beside the one it named.
 */
export const idStaysWithItsHost = () => !hasMoved;

/** No two hosts have the same id. */
export const idsAreUnique = () => new Set(ids).size === ids.length;

/** A host answers to its name and port, by which another process may know it. */
export const hostAnswersToItsAddress = () =>
  looked.every((host) => found(addressed(running(host))) === host);

/** A call reaches a host of the project that the agent was last shown under the id. */
export const reachesTheProjectItMet = () => !reachedAnother;

export const stops = () => {
  if (clients !== "undecided" && up.length === 0) {
    process.exit();
  }
};
