/**
 * What becomes of typed code as its cell changes: which revision its edit replaces,
 * when it conflicts with someone else's code, and which cell it belongs to after its
 * notebook opens under new ids.
 *
 * A draft remembers the code it was typed over and the etag of that cell. An etag also
 * covers the cell's name and settings, so an etag that moved while the code stayed the
 * same is no reason to refuse the draft. Someone renamed the cell or hid its code,
 * often the same person.
 *
 * Every function is pure. `Drafts.ts` keeps the drafts, and `Drafts.tla.ts` checks these
 * functions against edits, reloads and lost answers in every order.
 *
 * @module
 */

/** Where a draft started. */
export interface Origin {
  /** The code it was typed over, or null when the host withheld it. */
  readonly from: string | null;
  /** The cell's etag then, or the one the host held when it refused the draft. */
  readonly base: string;
  /** Set when the host refused the draft because someone changed the cell first. */
  readonly conflict: boolean;
}

/** Typed code and where it started. */
export interface Typed extends Origin {
  readonly code: string;
}

/** A cell's code and etag, as the page shows them. */
export interface Shown {
  readonly code: string | null;
  readonly etag: string;
}

/**
 * Where a draft that now reads `code` started, or undefined when it says what the cell
 * says, so nothing is left to send.
 *
 * The first keystroke fixes the origin, and later ones keep it.
 */
export const typed = (
  draft: Origin | undefined,
  cell: Shown,
  code: string,
): Origin | undefined =>
  code === cell.code
    ? undefined
    : (draft ?? { from: cell.code, base: cell.etag, conflict: false });

/**
 * The etag a draft's edit names as its precondition.
 *
 * While the cell still holds the code the draft was typed over, that is the etag on
 * screen, whatever name and settings the cell has by now.
 */
export const baseOf = (draft: Origin, cell: Shown): string =>
  cell.code !== null && cell.code === draft.from ? cell.etag : draft.base;

/**
 * A draft whose edit the host refused with `412`, holding the revision `current`. Once
 * the page shows that revision's code, sending the draft again replaces it on purpose.
 */
export const refused = (draft: Origin, current: string | null): Origin => ({
  from: draft.from,
  base: current ?? draft.base,
  conflict: true,
});

/**
 * Whether sending a draft replaces code someone else wrote, as its person was told. A
 * refusal for a new name or new settings is none, once the page shows them.
 */
export const conflicts = (draft: Origin, cell: Shown): boolean =>
  draft.conflict && cell.code !== draft.from;

/**
 * What is left of a draft once the host took `sent` as the revision `etag`: nothing, or
 * the code typed since, over the revision it wrote.
 */
export const accepted = (
  draft: Typed,
  sent: string,
  etag: string,
): Origin | undefined =>
  draft.code === sent ? undefined : { from: sent, base: etag, conflict: false };

/** Whether the host holds a draft's code, whoever sent it. */
export const landed = (draft: Typed, cell: Shown): boolean => draft.code === cell.code;

/** A cell of a reopened notebook, as much as it takes to know it again. */
export interface Seen {
  readonly id: string;
  readonly name: string;
  readonly etag: string;
}

/**
 * Which cell of a reopened notebook each draft belongs to, by the draft's earlier cell.
 *
 * An etag names a cell's code, name and settings, so an equal one finds the cell the
 * draft began from, whatever id it has now. A named cell that changed keeps its draft,
 * whose edit then fails as a conflict. A draft that finds no cell is left out, since
 * another cell may have taken its id. `taken` holds the cells that have a draft already.
 */
export const homes = (
  drafts: ReadonlyMap<string, { readonly base: string; readonly name: string }>,
  cells: ReadonlyArray<Seen>,
  taken: ReadonlySet<string>,
): ReadonlyMap<string, string> => {
  const found = new Map<string, string>();
  const used = new Set(taken);
  const settle = (
    find: (
      id: string,
      draft: { readonly base: string; readonly name: string },
      free: ReadonlyArray<Seen>,
    ) => Seen | undefined,
  ) => {
    for (const [id, draft] of drafts) {
      if (found.has(id)) {
        continue;
      }
      const cell = find(
        id,
        draft,
        cells.filter((candidate) => !used.has(candidate.id)),
      );
      if (cell !== undefined) {
        found.set(id, cell.id);
        used.add(cell.id);
      }
    }
  };

  // The surest matches go first, so a guess for one draft never takes another's cell.
  settle((id, draft, free) =>
    free.find((cell) => cell.id === id && cell.etag === draft.base),
  );
  settle((_, draft, free) =>
    free.find((cell) => cell.name !== "_" && cell.name === draft.name),
  );
  settle((_, draft, free) => {
    const equal = free.filter((cell) => cell.etag === draft.base);
    return equal.length === 1 ? equal[0] : undefined;
  });

  return found;
};
