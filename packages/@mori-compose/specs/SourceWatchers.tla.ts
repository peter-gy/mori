/**
 * The sessions that links share while they follow one source notebook, across restarts of
 * the source's host.
 *
 * Resolving a locator reuses the live session of the notebook at the path, and waits until
 * the session has its state. A restart ends every session, and the notebook comes back
 * under a new id, so a link that lost its source resolves its locator again. A link can
 * end at any moment, as when its cell runs again, also while it resolves. A person who
 * restarts a source expects their links to follow it again, and the source to see no
 * reader that is gone.
 *
 * @covers packages/@mori-compose/src/Sources.ts#Sources.resolve 88a3f83811e53ede
 * @covers packages/@mori-compose/src/Links.ts#attach 43b5d92ccb913896
 * @covers packages/@mori-compose/src/Links.ts#lost c821d9f0bd6e3a20
 * @covers packages/@mori-compose/src/Links.ts#recover 7bcd14b626b91852
 * @covers packages/@mori-compose/src/Links.ts#clear 88fa0bbec7c85fc3
 * @bounds two links on one source notebook, one restart of its host
 * @omits the catalog's own stream, whose changes only wake the links, and the wait before
 * a source that did not answer is asked again, which delays `resolves` and no more, and a
 * notebook that came back with other code, which waits for a person or for that code
 * @mutation reusesEnded noEndedHandout a resolve hands out the cached session although its stream ended
 * @mutation openAnew liveSessionsShared a resolve opens a session although a live one is cached
 * @mutation closesTwice usersCounted a binding closed twice counts twice
 * @mutation leaksEndedLink noAbandonedSession a link that ended while it resolved keeps the binding open
 * @mutation neverRecovers lostLinkFollowsAgain a link resolves again only while its old session is connected
 * @module
 */
const variant = "none" as
  | "none"
  | "reusesEnded"
  | "openAnew"
  | "closesTwice"
  | "leaksEndedLink"
  | "neverRecovers";

type Link = "a" | "b";
type Session = 0 | 1 | 2 | 3;

const links: ReadonlyArray<Link> = ["a", "b"];
const sessions: ReadonlyArray<Session> = [0, 1, 2, 3];

// The sessions opened so far: whether each stream ended, and its users.
let opened = 0;
const ended = new Set<number>();
const users = new Map<number, number>();
// The session `#notebooks` holds for the notebook now at the path.
let cached: number | "none" = "none";
let restarts = 0;
// What each link does, the session it follows, and the one it waits for.
const alive = new Map<Link, boolean>([
  ["a", true],
  ["b", true],
]);
const follows = new Map<Link, number | "none">([
  ["a", "none"],
  ["b", "none"],
]);
const awaits = new Map<Link, number | "none">([
  ["a", "none"],
  ["b", "none"],
]);
// Observation: a resolve handed out a session whose stream had ended.
let handedEnded = false;

const sessionOf = (of: Map<Link, number | "none">, link: Link) =>
  of.get(link) ?? "none";

/** The binding's close(): the last user closes the session and drops its entry. */
const close = (session: number | "none") => {
  if (session === "none") {
    return;
  }
  const left = (users.get(session) ?? 0) - (variant === "closesTwice" ? 2 : 1);
  users.set(session, left);
  if (left <= 0) {
    ended.add(session);
    if (cached === session) {
      cached = "none";
    }
  }
};

/** Whether the link has no source to follow: Links' `lost`. */
const isLost = (link: Link) => {
  const session = sessionOf(follows, link);
  return session === "none" || (ended.has(session) && variant !== "neverRecovers");
};

/** resolve(): takes the live cached session or a new one, and waits for its state. @fair */
export const resolves = (link: Link) => {
  if (alive.get(link) !== true || sessionOf(awaits, link) !== "none" || !isLost(link)) {
    return;
  }
  let session = cached;
  if (
    session === "none" ||
    (ended.has(session) && variant !== "reusesEnded") ||
    variant === "openAnew"
  ) {
    if (opened === sessions.length) {
      return;
    }
    session = opened;
    opened += 1;
    users.set(session, 0);
  }
  cached = session;
  users.set(session, (users.get(session) ?? 0) + 1);
  handedEnded ||= ended.has(session);
  awaits.set(link, session);
};

/**
 * attach(): the session has its state, and the link follows it in place of the one it
 * had. A session whose stream ended first fails the resolve, which closes the binding.
 *
 * @fair
 */
export const attaches = (link: Link) => {
  const session = sessionOf(awaits, link);
  if (session === "none") {
    return;
  }
  awaits.set(link, "none");
  if (alive.get(link) !== true) {
    if (variant !== "leaksEndedLink") {
      close(session);
    }
  } else if (ended.has(session)) {
    close(session);
  } else {
    close(sessionOf(follows, link));
    follows.set(link, session);
  }
};

/** The link's cell runs again, or its runtime ends: clear() closes what it follows. */
export const linkEnds = (link: Link) => {
  if (alive.get(link) !== true) {
    return;
  }
  alive.set(link, false);
  close(sessionOf(follows, link));
  follows.set(link, "none");
};

/** The source's host restarts, which ends every session it served for good. */
export const hostRestarts = () => {
  if (restarts === 1) {
    return;
  }
  restarts += 1;
  for (const session of sessions) {
    if (session < opened) {
      ended.add(session);
    }
  }
  // The restarted host lists the notebook under a new id, which has no session yet.
  cached = variant === "reusesEnded" ? cached : "none";
};

// Rules

/** A resolve never hands a link a session whose stream already ended. */
export const noEndedHandout = () => !handedEnded;

const holds = (link: Link, session: number) =>
  sessionOf(follows, link) === session || sessionOf(awaits, link) === session;

/** Two links that follow or await live sessions of the notebook share one. */
export const liveSessionsShared = () =>
  sessions.filter(
    (session) => !ended.has(session) && links.some((link) => holds(link, session)),
  ).length <= 1;

/** A session nobody follows or awaits is closed, so its source sees no reader left. */
export const noAbandonedSession = () =>
  sessions.every(
    (session) =>
      session >= opened ||
      ended.has(session) ||
      links.some((link) => holds(link, session)),
  );

/** A session's user count is the number of links that follow or await it. */
export const usersCounted = () =>
  sessions.every(
    (session) =>
      session >= opened ||
      users.get(session) === links.filter((link) => holds(link, session)).length,
  );

const everyLinkFollows = () =>
  links.every((link) => {
    const session = sessionOf(follows, link);
    return alive.get(link) !== true || (session !== "none" && !ended.has(session));
  });

/**
 * A link whose source went away follows it again, unless the link ends first.
 *
 * @leadsTo everyLinkFollows
 */
export const lostLinkFollowsAgain = () => !everyLinkFollows();

export const stops = () => {
  if (links.every((link) => sessionOf(awaits, link) === "none") && everyLinkFollows()) {
    process.exit();
  }
};
