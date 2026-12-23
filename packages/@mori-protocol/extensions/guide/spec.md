# Guides for agents

A host tells agents how to work with its notebooks through `mori.guide` records on the catalog stream. An agent client reads them when it connects and layers the ones that apply to a notebook, so every agent learns the same rules whichever client connects it.

Capitalized MUST, MUST NOT, SHOULD, and MAY follow [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119). The [Effect module](../../src/extensions/guide.ts) defines the record and `Guide.compose`, which layers guides the way every mori client does.

```text
event: mori.guide
data: {"mori.guide":{"id":"mori.sql","layer":"host","languages":null,"source":"@mori/sql","title":"SQL notebooks","body":"Read the schema with data_query before you write SQL."}}
```

`layer` tags the record.

| `layer`   | Covers                                             | Fields of its own                                                                                  |
| --------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `host`    | The notebooks of a whole host.                     | `languages`, the cell languages it covers as LSP language identifiers, or null for every notebook. |
| `engine`  | The cells one engine runs, as in a composite host. | `languages`, as for `host`.                                                                        |
| `project` | The notebooks of one project.                      | `project_id`, the project.                                                                         |

Every guide also has an `id`, a `source` that says who wrote it, such as `@mori/sql` or `AGENTS.md`, a `title`, and a Markdown `body`. The `id` MUST be unique within the host, such as `mori.sql` or `project:<project id>`. A project guide MUST name a project the catalog carries.

A notebook adds its own guidance as Markdown under `app_config["mori.guide"]`, which a client changes with [`mori.notebook.configure`](../config/spec.md).

## Composing a notebook's guide

A client MUST compose a notebook's guide in this order:

1. the `host` guides whose `languages` are null or name a language of the notebook's cells,
2. the `engine` guides, chosen the same way,
3. the `project` guide of the notebook's project,
4. the notebook's own guidance.

Guides of one layer keep the order the host published them in. Where two disagree, the later one wins. A client MAY put its own instructions first, such as how its tools work.

## Lifetime

A guide lives as long as the host declares it. A host MAY derive a project's guide from the `AGENTS.md` at the project's root. It then MUST publish the guide again when the file changes, and MUST send `mori.guide.removed` when the file goes away.

The [conformance tests](conformance/test_guide.py) hold a host to these requirements, and the [composition tests](../../tests/Guide.test.ts) cover the order.
