/**
 * StyleX-styled `effect/ui/kit` surface primitives and layout helpers.
 *
 * Encapsulates reusable dialog, popup, field, visually-hidden, and button/link styles
 * once with compiled atomic StyleX rules so views never duplicate raw CSS class
 * conventions or leak styles across package boundaries.
 *
 * @module
 */
import * as stylex from "@stylexjs/stylex";
import type { Html } from "effect/ui/html";
import { sx } from "./sx.ts";
import {
  colors,
  fonts,
  motion,
  radii,
  shadows,
  space,
  text,
  tones,
  z,
} from "./tokens.stylex.ts";

/** Shared StyleX sheet for surfaces, forms, kit popups, and utility patterns. */
export const kitStyles = stylex.create({
  srOnly: {
    position: "absolute",
    width: "1px",
    height: "1px",
    padding: 0,
    margin: "-1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
    borderWidth: 0,
  },
  dialogBackdrop: {
    position: "fixed",
    inset: 0,
    zIndex: z.dialog,
    backgroundColor: colors.backdrop,
    transitionProperty: "opacity",
    transitionDuration: motion.fast,
    transitionTimingFunction: motion.ease,
    opacity: {
      default: 1,
      "[data-starting-style]": 0,
      "[data-ending-style]": 0,
    },
  },
  dialogPopup: {
    position: "fixed",
    top: "50%",
    left: "50%",
    zIndex: z.dialog,
    width: "min(440px, calc(100vw - 32px))",
    maxHeight: "calc(100vh - 48px)",
    overflow: "auto",
    padding: space.s5,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    boxShadow: shadows.popup,
    color: colors.inkBody,
    fontFamily: fonts.sans,
    fontSize: text.body,
    transform: {
      default: "translate(-50%, -50%) scale(1)",
      "[data-starting-style]": "translate(-50%, -48%) scale(0.98)",
      "[data-ending-style]": "translate(-50%, -48%) scale(0.98)",
    },
    opacity: {
      default: 1,
      "[data-starting-style]": 0,
      "[data-ending-style]": 0,
    },
    transitionProperty: "opacity, transform",
    transitionDuration: motion.fast,
    transitionTimingFunction: motion.ease,
  },
  dialogTitle: {
    margin: 0,
    color: colors.ink,
    fontSize: text.bodyLg,
    fontWeight: 600,
    letterSpacing: "-0.015em",
    lineHeight: 1.3,
  },
  dialogDescription: {
    margin: `${space.s2} 0 0`,
    color: colors.inkMuted,
    fontSize: text.ui,
    lineHeight: 1.5,
  },
  dialogActions: {
    display: "flex",
    justifyContent: "flex-end",
    gap: space.s2,
    marginTop: space.s5,
  },
  field: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    marginTop: space.s3,
  },
  fieldLabel: {
    color: colors.ink,
    fontSize: text.caption,
    fontWeight: 500,
  },
  fieldError: {
    margin: `${space.s2} 0 0`,
    color: tones.failed,
    fontSize: text.caption,
    lineHeight: 1.4,
  },
  input: {
    width: "100%",
    minHeight: "34px",
    padding: `6px ${space.s3}`,
    borderRadius: radii.sm,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: colors.hairlineStrong,
      ":focus": colors.ink,
    },
    backgroundColor: colors.surface,
    color: colors.ink,
    fontFamily: fonts.sans,
    fontSize: text.ui,
    outline: "none",
    boxShadow: {
      default: "none",
      ":focus": `0 0 0 2px ${colors.focusRing}`,
    },
    transitionProperty: "border-color, box-shadow",
    transitionDuration: motion.fast,
  },
  inputMono: {
    fontFamily: fonts.mono,
    fontSize: text.caption,
  },
  dangerButton: {
    backgroundColor: {
      default: tones.failed,
      ":hover": tones.failed,
    },
    color: "#ffffff",
    borderColor: "transparent",
    filter: {
      default: "none",
      ":hover": "brightness(0.92)",
    },
  },
  linkReset: {
    textDecoration: "none",
    color: "inherit",
  },
});

/** Screen-reader-only visually hidden span. */
export const SrOnly = <Msg>(h: Pick<Html.H<Msg>, "span">) =>
  sx(h.span, stylex.attrs(kitStyles.srOnly));

/** Styled danger primary button that works inside any container or dialog. */
export const DangerButton = <Msg>(
  h: Pick<Html.H<Msg>, "button">,
  options: { readonly size?: "sm" | "md" } = {},
) =>
  sx(
    h.button.class("md-button").attrs({
      type: "button",
      "data-variant": "primary",
      "data-tone": "danger",
      "data-size": options.size ?? "md",
    }),
    stylex.attrs(kitStyles.dangerButton),
  );

/** Styled `<a>` element sharing mori's button visual contract. */
export const LinkButton = <Msg>(
  h: Pick<Html.H<Msg>, "a">,
  options: {
    readonly variant?: "primary" | "secondary" | "quiet" | "control" | "accent";
    readonly size?: "sm" | "md";
  } = {},
) =>
  sx(
    h.a.class("md-button").attrs({
      "data-variant": options.variant ?? "secondary",
      "data-size": options.size ?? "md",
    }),
    stylex.attrs(kitStyles.linkReset),
  );
