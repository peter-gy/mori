/** The errors a command prints without a stack. @module */
import { CliError } from "effect/cli";

/** A command failed in a way the person can fix, so it prints without a stack. */
export class UsageError extends Error {
  override readonly name = "UsageError";

  override get [CliError.userMessage]() {
    return this.message;
  }
}
