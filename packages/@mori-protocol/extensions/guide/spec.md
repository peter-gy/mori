# Guides for agents

A host tells agents how to work with its notebooks through `mori.guide` records on the catalog stream. An agent client reads them when it connects and layers the ones that apply to a notebook, so every agent learns the same rules whichever client connects it. The [Effect module](../../src/extensions/guide.ts) defines the record and `Guide.compose`, which layers guides the way every mori client does.

```text
event: mori.guide
data: {"mori.guide":{"id":"mori.sql","layer":"engine","project_id":null,"languages":["sql"],"source":"@mori/sql","title":"SQL notebooks","body":"Read the schema with data_query before you write SQL."}}
```

| Field        | Meaning                                                                                                         |
| ------------ | --------------------------------------------------------------------------------------------------------------- |
| `id`         | Stable within the host, such as `mori.sql` or `project:<project id>`.                                           |
| `layer`      | `host`, `engine`, or `project`, from the broadest layer to the narrowest.                                       |
| `project_id` | The project a `project` guide belongs to, and null for the other layers.                                        |
| `languages`  | The cell languages, as LSP language identifiers, a `host` or `engine` guide covers, or null for every notebook. |
| `source`     | Who wrote it, such as `@mori/sql` or `AGENTS.md`.                                                               |
| `title`      | The section title.                                                                                              |
| `body`       | Markdown.                                                                                                       |

A notebook adds its own guidance as Markdown under `app_config["mori.guide"]`, which a client changes with [`mori.notebook.configure`](../config/spec.md).

## Composing a notebook's guide

A client composes one notebook's guide from the host's `host` guides, the `engine` guides whose languages the notebook's cells use, the `project` guide of the notebook's project, and the notebook's own guidance. A client may put its own instructions first, such as how its tools work, as mori's agent toolkit does. Guides of one layer keep the order the host published them in. Where two disagree, the later and more specific one wins.

## Lifetime

A guide lives as long as the host declares it. A project guide, which a host derives from an `AGENTS.md` at the project's root, changes when that file changes and is removed with `mori.guide.removed` when the file or the project goes away. A reset discards every guide, and the snapshot that follows lists the current ones. The [conformance tests](conformance/test_guide.py) check that the host publishes guides that decode, that every project guide names a project in the same snapshot, and that writing an `AGENTS.md` at a project's root publishes its guide and deleting it publishes `mori.guide.removed`.
