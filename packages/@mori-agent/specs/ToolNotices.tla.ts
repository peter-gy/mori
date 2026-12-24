/**
 * A client with a session over HTTP that reads the tools, and the event stream that tells
 * it when they changed, as @mori/agent serves both.
 *
 * The client begins a session, reads the tools once, and opens the stream at some point
 * after that. The connection can drop with notices on their way, and the client opens it
 * again. The tools change at any time. A notice makes the client read them again.
 *
 * @covers packages/@mori-agent/src/internal/notices.ts#serve 4d8505475df6e941
 * @covers packages/@mori-agent/src/internal/notices.ts#events fd6fbb132b554937
 * @covers packages/@mori-agent/src/Mcp.ts#announce 36b85a695fe07f8d
 * @bounds one client, two changes, one lost connection
 * @omits a client that never opens a stream, which hears nothing, and a session that the
 *   server let go, whose client begins a new one
 * @mutation countsFromTheStream quietMeansCurrent a stream counts from the session's start, so a change before it opened is told
 * @mutation countsWhatWasSent quietMeansCurrent a notice that was sent can be lost, so the next connection tells of it again
 * @module
 */
const variant = "none" as "none" | "countsFromTheStream" | "countsWhatWasSent";

/** How often the tools changed, and what the client last read. */
let changes: 0 | 1 | 2 = 0;
let listed = -1;

/** The changes when the session began, or -1 before that. */
let since = -1;
let stream: "closed" | "open" = "closed";
let drops = 0;
/** The latest change the open stream took up, and whether a notice is on its way. */
let taken = 0;
let isOnItsWay = false;

export const toolsChange = () => {
  if (changes < 2) {
    changes = changes === 0 ? 1 : 2;
  }
};

export const begins = () => {
  if (since < 0) {
    since = changes;
  }
};

export const lists = () => {
  if (since >= 0 && listed < 0) {
    listed = changes;
  }
};

export const opens = () => {
  if (listed < 0 || stream === "open") {
    return;
  }
  stream = "open";
  taken = variant === "countsFromTheStream" ? changes : since;
};

// events(): the stream takes up the latest count, which can stand for several changes.
export const tells = () => {
  if (stream === "open" && changes > taken) {
    taken = changes;
    isOnItsWay = true;
    if (variant === "countsWhatWasSent") {
      since = changes;
    }
  }
};

// A notice arrives, and the client reads the tools again.
export const hears = () => {
  if (isOnItsWay) {
    isOnItsWay = false;
    listed = changes;
  }
};

export const drop = () => {
  if (stream === "open" && drops === 0) {
    drops = 1;
    stream = "closed";
    isOnItsWay = false;
  }
};

/** With its stream open and nothing on its way, a client knows the tools there are. */
export const quietMeansCurrent = () =>
  stream === "closed" || isOnItsWay || taken !== changes || listed === changes;

export const stops = () => {
  if (stream === "open" && !isOnItsWay && taken === changes) {
    process.exit();
  }
};
