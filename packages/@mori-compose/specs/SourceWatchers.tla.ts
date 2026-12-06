/**
 * The catalog and notebook sessions `Sources` shares between the links bound to one
 * source notebook: resolving reuses a live session, a session whose stream ended gives
 * way to a new one, and the last user to close a session closes it.
 *
 * @covers packages/@mori-compose/src/Sources.ts 2be4171891d599d3
 * @bounds two links on one source notebook, three notebook sessions, two catalog sessions
 * @module
 */
type User = "u1" | "u2";
type Id = "s1" | "s2" | "s3";

const users: ReadonlyArray<User> = ["u1", "u2"];
const ids: ReadonlyArray<Id> = ["s1", "s2", "s3"];

// The catalog session `#hosts` caches, and whether its stream ended.
let catalogs = 1;
let catalogClosed = false;
// Each notebook session that exists: whether its stream ended, and its users.
const closed = new Map<Id, boolean>();
const usersOf = new Map<Id, number>();
// The notebook session `#notebooks` holds for the source notebook.
let cached: Id | "none" = "none";
// The session each link's binding holds.
const held = new Map<User, Id | "none">([
  ["u1", "none"],
  ["u2", "none"],
]);
// Observation: a resolve handed out a session whose stream had ended.
let handedEnded = false;

// resolve(): #catalog() then the cached watcher, or a new session.
export const resolve = (user: User) => {
  if (held.get(user) !== "none") {
    return;
  }
  if (catalogClosed) {
    if (catalogs === 2) {
      return;
    }
    catalogs += 1;
    catalogClosed = false;
  }
  let session = cached;
  if (session === "none" || closed.get(session) === true) {
    const fresh = ids.find((id) => !closed.has(id));
    if (fresh === undefined) {
      return;
    }
    closed.set(fresh, false);
    usersOf.set(fresh, 0);
    session = fresh;
  }
  cached = session;
  usersOf.set(session, (usersOf.get(session) ?? 0) + 1);
  handedEnded ||= closed.get(session) === true;
  held.set(user, session);
};

// The binding's close(): the last user closes the session and drops its entry.
export const close = (user: User) => {
  const session = held.get(user);
  if (session === undefined || session === "none") {
    return;
  }
  held.set(user, "none");
  const left = (usersOf.get(session) ?? 1) - 1;
  usersOf.set(session, left);
  if (left === 0) {
    closed.set(session, true);
    if (cached === session) {
      cached = "none";
    }
  }
};

// A notebook session's stream ends, as after four refusals.
export const sessionEnds = () => {
  if (cached === "none") {
    return;
  }
  closed.set(cached, true);
};

// The catalog session's stream ends.
export const catalogEnds = () => {
  catalogClosed = true;
};

// Rules

/** A resolve never hands a link a session whose stream already ended. */
export const noEndedHandout = () => !handedEnded;

/** Two links that hold live sessions of the same notebook share one. */
export const liveSessionsShared = () => {
  const live = users.flatMap((user) => {
    const session = held.get(user) ?? "none";
    return session !== "none" && closed.get(session) === false ? [session] : [];
  });
  return new Set(live).size <= 1;
};

/** A session's user count is the number of links holding it. */
export const usersCounted = () =>
  ids.every(
    (id) =>
      !usersOf.has(id) ||
      closed.get(id) === true ||
      usersOf.get(id) === users.filter((user) => held.get(user) === id).length,
  );
