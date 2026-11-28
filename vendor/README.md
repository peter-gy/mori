# marimo dependencies

`bun setup` prepares the host protocol and the client here from the GitHub revision in
the `marimo` field in [package.json](../package.json). Generated files are ignored by
version control.

Use `MARIMO_CHECKOUT=../marimo bun setup` to develop against a local checkout. The
upstream workspace uses its pinned pnpm version and lockfile, and mori uses Bun.
