/**
 * When a window has room for one view at a time.
 *
 * `style.css` turns popups and dialogs into bottom sheets under the same conditions. A
 * media query can't read a constant, so a test keeps the two equal.
 *
 * @module
 */

/** Matches a phone, upright or on its side, and a window as small as one. */
export const compact =
  "(max-width: 760px), (max-height: 500px) and (max-width: 1000px)";

/** Matches a phone on its side, where height is scarcer than width. */
export const landscape =
  "(max-height: 500px) and (max-width: 1000px) and (orientation: landscape)";
