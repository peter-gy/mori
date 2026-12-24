/**
 * One document whose file another program goes on changing while a person saves, reloads,
 * overwrites, moves or deletes it.
 *
 * `FileStore` knows the text its document last read or wrote, and goes on without a
 * question only while the path holds that text. Another file with the same text counts, as
 * an editor that saves by renaming or a checkout leaves one, unless a second document
 * names the path too. Anything else is refused, and the next save asks about the text it
 * found. A decision to overwrite names that text, so it covers the version the person was
 * asked about in whichever file it stands, and no other one. The person may send it late,
 * or again after its answer was lost. Someone who answered too late is also offered to save
 * over whatever is there, so a program that goes on writing cannot keep them from saving.
 *
 * The store changes one file at a time, and `FileSave.tla.ts` and `FileMove.tla.ts`
 * describe the steps of each change.
 *
 * @covers packages/@mori-core/src/FileStore.ts#make b28c827e250eab4d
 * @covers packages/@mori-core/src/FileStore.ts#changed 60c4b4efa963c233
 * @covers packages/@mori-core/src/FileStore.ts#question 63e9a787b46f1d22
 * @covers packages/@mori-core/src/Files.ts#saveOnce 2227e301db45caae
 * @covers packages/@mori-core/src/Files.ts#meets 67bb3b0ce59ec4aa
 * @covers packages/@mori-core/src/Files.ts#overwriting 46be774a22971d1b
 * @covers packages/@mori-core/src/Files.ts#save 6c086dd68b873247
 * @covers packages/@mori-core/src/Files.ts#remove 67d291bec2af46b7
 * @covers packages/@mori-core/src/Files.ts#move 9e402cc19b45598c
 * @bounds one document, two texts of another program, which changes the file three times, and a second document that names the path or not
 * @omits whose file it is while two documents name one path, which is in FileStore.tla.ts
 * @mutation goesByIdentity asksOnlyAboutADifference a file with the text the document knows counts as its own
 * @mutation asksAgain asksOnlyAboutADifference a decision covers the text it names in whichever file that stands
 * @mutation overwritesAnything takesOnlyWhatSomeoneSaw a decision covers only the text it names
 * @mutation asksForEver aLateAnswerHasAWayOut someone whose decision came too late may save over whatever is there
 * @mutation savesUnread takesOnlyWhatSomeoneSaw a save without a decision compares the file with the text the document knows
 * @mutation deletesUnread takesOnlyWhatSomeoneSaw a deletion compares the file with the text the document knows
 * @module
 */
const variant = "none" as
  | "none"
  | "goesByIdentity"
  | "asksAgain"
  | "overwritesAnything"
  | "asksForEver"
  | "savesUnread"
  | "deletesUnread";

/** What the document was created with, what it saves, and what another program writes. */
type Text = "created" | "mine" | "theirs" | "later";
/** What a save finds at the path and asks about. */
type Version = Text | "deleted";

// The file at the document's path: its text, and whether it is the very file the store
// last read or wrote.
let there: Version = "created";
let same = true;
// `held`, the text the store knows.
let known: Text = "created";
let stage: "listed" | "gone" = "listed";
// Whether a second document names the path.
let shared = false;
let changes = 0;
// The versions the person was asked about. A client only sends back what it was offered.
const asked = new Set<Version>();
// Whether the person was offered to save over whatever is there, and whether they answered
// too late with no such offer.
let offeredAny = false;
let stuck = false;

// Observations for the rules: whether a text went that nobody saw, and whether something
// was refused over a text that the document knew or the person had decided about.
let tookUnseen = false;
let askedForNothing = false;

// Files' `meets`: whether the path holds what the document knows.
const knows = () =>
  there === known && (same || !(shared || variant === "goesByIdentity"));

/** The text at the path goes, by a save over it or a deletion. */
const take = () => {
  if (there !== "deleted" && there !== known && !asked.has(there)) {
    tookUnseen = true;
  }
};

/** A refusal that names `decision` as the version it is about, if it carried one. */
const refuse = (decision: "none" | Version | "any") => {
  if ((there === known && !shared) || decision === there) {
    askedForNothing = true;
  }
};

// FileStore.save and Files.save. Another program may write between the save's read and its
// commit, which FileSave.tla.ts describes.
export const save = (decision: "none" | Version | "any") => {
  const offered =
    decision === "none" || (decision === "any" ? offeredAny : asked.has(decision));

  if (stage === "gone" || !offered) {
    return;
  }
  const decided =
    variant === "overwritesAnything"
      ? decision !== "none"
      : decision === "any" || (decision === there && (same || variant !== "asksAgain"));

  if (!knows() && !decided && variant !== "savesUnread") {
    refuse(decision);
    asked.add(there);

    if (decision !== "none") {
      offeredAny = variant !== "asksForEver";
      stuck = !offeredAny;
    }
    return;
  }
  if (decision !== "any") {
    take();
  }
  there = "mine";
  known = "mine";
  same = true;
};

// FileStore.save with the decision to reload, which the notebook adopts.
export const reload = () => {
  if (stage === "gone" || there === "deleted" || !asked.has(there)) {
    return;
  }
  known = there;
  same = true;
};

// FileStore.update and Files.move: what someone wrote into the document's own file moves
// with it, and the store goes on with the file it moved.
export const move = () => {
  if (stage === "gone") {
    return;
  }
  if (there === "deleted" || !(same || knows())) {
    refuse("none");
    return;
  }
  same = true;
  shared = false;
};

// FileStore.delete and Files.remove. While a second document names the path, the document
// leaves without a question and the file stays.
export const remove = () => {
  if (stage === "gone") {
    return;
  }
  if (there !== "deleted" && !knows() && variant !== "deletesUnread") {
    refuse("none");

    if (shared) {
      stage = "gone";
    }
    return;
  }
  take();
  there = "deleted";
  stage = "gone";
};

// A second document gets the path, as when a client creates one after the file went.
export const nameThePath = () => {
  if (shared || stage === "gone") {
    return;
  }
  shared = true;
};

const mayChange = () => changes < 3 && stage === "listed";

// Another program writes into the file, or puts a file of its own in its place. Both keep
// or change the identity, whatever the text.
export const theyWrite = (
  text: "theirs" | "later",
  into: "the file" | "a new file",
) => {
  if (!mayChange() || (there === "deleted" && into === "the file")) {
    return;
  }
  there = text;
  same = same && into === "the file";
  changes += 1;
};

// Another program replaces the file with a copy of it.
export const theyCopy = () => {
  if (!mayChange() || there === "deleted" || !same) {
    return;
  }
  same = false;
  changes += 1;
};

// Another program removes the file.
export const theyRemove = () => {
  if (!mayChange() || there === "deleted") {
    return;
  }
  there = "deleted";
  same = false;
  changes += 1;
};

// Rules

/**
 * A save or deletion takes only a text the document knew or the person was asked about,
 * unless they chose to save over whatever is there.
 */
export const takesOnlyWhatSomeoneSaw = () => !tookUnseen;

/** Someone who answered too late can save whatever another program goes on writing. */
export const aLateAnswerHasAWayOut = () => !stuck;

/**
 * Nobody is asked about a text the document knows, nor again about one they decided to
 * overwrite, in whichever file it stands.
 */
export const asksOnlyAboutADifference = () => !askedForNothing;

/**
 * What a property test compares with a real document and its file. It returns a record, not
 * a boolean, so tla-ts evaluates it without treating it as a rule.
 */
export const observe = () => ({ there, stage, changes });

export const stops = () => {
  if (stage === "gone") {
    process.exit();
  }
};
