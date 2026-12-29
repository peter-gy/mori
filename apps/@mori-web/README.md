# @mori/web

The browser app opens documents from connected hosts and shows each document in up to three linked panes. A document is what one notebook file holds, such as a `.py`, `.mori`, or `.sql` file, and the Notebook, Canvas, Graph, and other views each show the same document. Start the [local demo](../../README.md#getting-started), or run `mori web --print-launch-link` to open hosts that are already running. [CLI commands](../@mori-cli/README.md#commands)

The app reads the launch key from the link's fragment, trades it for a session token with the gateway, and removes it from the address bar. Every request sends the token as `Authorization: Bearer <token>`, and the tab keeps it in `sessionStorage`, so a reload keeps the session and a new tab needs the launch link. A tab without a session shows how to open the link, or signs in by itself where `mori web --sign-in` names [a place for that](../@mori-cli/README.md#serving-the-web-app-on-another-origin). A gateway that starts again ends every session, and an open tab then asks for the new link over the page, which keeps its unsent work underneath. While the gateway does not answer, the page says so and asks again every two seconds.

## Query the demo data

1. Open the demo link and choose **ecommerce_analytics.duckdb** under **DuckDB + SQLite**. **Database** lists the relations by schema and reads no rows until you choose one. Choose **customer_ltv_segments** in the `analytics` schema. It opens beside the list, or in its place in a narrow pane, where **All relations** leads back. Its rows appear at once under the **Data** tab, with each column's distribution in the header. **Columns** lists each column's type and constraints, **Definition** shows the view's SQL, and **Preview rows** runs a query limited to 100 rows.
2. Choose **Insert query**, then **Open query cell**. Use **Run cell** to run the generated SQL against the same DuckDB database.

   ```sql
   SELECT * FROM "analytics"."customer_ltv_segments"
   LIMIT 100;
   ```

3. Switch the Database pane to **Results** using its view picker, then select the query under **Cell output**, or step through the outputs with the buttons beside it. Choose **Search rows** and type to find text across the result. Hover the bars under `segment` to read each value's count, then select the **vip** bar to filter the result. Choose **Table actions**, then **Download Parquet**, and save the file. The file contains the matching rows across all pages.
4. Choose **Run document** to run the document's own story. Select **lines** under **Cell output**, a result of tens of thousands of order lines. Select the **Apparel** bar under `department`, and choose the chevron beside `unit_price` for its full histogram and filters. Choose **Table actions**, then **Selection SQL** and **Add query cell**, and the document gains a query for the filtered lines right after `lines`.
5. Return to **All hosts** and open **research_graph.sqlite**. In **Database**, choose **venue_impact** in `main` and select **Preview rows**. This query runs in SQLite and shows 24 venues with their paper counts, mean citation counts, and open-access shares. Use **Insert query** to keep the SQL in that document.

To start an independent query document, choose **New document** on the **DuckDB + SQLite** host card. Choose **DuckDB scratch documents**, enter `query-practice.sql` in **Path**, and choose **New document**. Scratch documents start with their own in-memory database. Choose **Add a cell**, paste this query with its own rows, and select **Run cell**.

```sql
SELECT *
FROM (VALUES ('standard', 42), ('high', 84)) AS segments(segment, revenue);
```

The result shows both segments. To change the displayed name, choose **Document actions**, then **Rename document**, and edit **Name**.

Open a database's own document when you want to query its existing tables. [Open your own data](../@mori-cli/README.md#open-data)

## Use Inputs

Choose **Inputs** in a pane's view picker. Each section appears when the document has an input of that kind.

| Section               | What changes                                                                                                                                                                                                                                                               |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Source parameters** | Release a dragged number or a held step button, toggle a switch, or confirm a typed value to rewrite the literal in the cell's source. The client runs the accepted revision and saves it when the host allows saving.                                                     |
| **Live bindings**     | Move a slider, press or hold a step button, type a number, toggle a switch, or choose **Apply** for text or JSON. The accepted value belongs to the running engine and appears in other attached clients. The source stays as it is, and a runtime restart starts from it. |
| **Pending prompts**   | Enter a reply and choose **Send** to answer a waiting execution, such as a Python cell calling `input()`. The host accepts one reply per prompt. Password prompts mask the field.                                                                                          |

A control shows the value you settle on at once. While the host works on one change you can go on, and only the last value follows it. A slider of a live binding also sends values while you move it, so the document follows your hand. It sends the next value once the run of the one before has ended, and the value you release at once. A source parameter sends only the value you release, because each change is an edit of the document. If someone else changes the value first, the control says so and shows theirs, and typed text stays in its field until you apply it again or press Esc.

A number or a chart in a C++ cell can be moved too, and the slider that leads to it follows. Drag the number sideways, use the arrow keys, or press it and type the one you want, such as `1m`. Drag a point of a chart up or down, after a tap on it when you use a finger. A line at the result names the slider that moves and lets you choose another. Esc during a drag puts everything back. In **savings.cpp**, pull "After 30 years" to $1,000,000 to see what to save each month.

Open **pricing.js** in the demo and select **Run stale** if results are missing. Increase `growth` under **Source parameters** to recalculate the subscription forecast, and the cell's code changes to the new value. Raise `churn` under **Live bindings**, and the forecast follows while the `churn` cell keeps its source. Turn off `annualBilling`, type `downturn` in `scenario` and choose **Apply**, or edit a price in the `plans` JSON, and the summary and the 2,000 simulated futures follow. In **orbits.js**, drag `speed` past 1.41 to watch the planet escape, and in **automata.js**, set `rule` to 30 for chaos. The SQL documents list their parameter cells here too: in **city_bikes.duckdb**, set `hour_from` to 16 and `hour_to` to 19 to see the evening flows reverse. Under **Lua**, **physics.lua** exposes the balls' gravity and radius as live bindings and `balls` and `restitution` as source parameters, and dragging `gravity` replays the animation under the new gravity. [Lua live values](../../packages/@mori-lua/README.md#live-values) Under **Composite**, **rides.mori** lists the Lua live values `hour` and `rain`, the JavaScript live value `temperature`, and the SQL source parameter `start_fill`. Drag `hour` to 17 and the DuckDB, JavaScript, and Lua cells that read it run again, so the map shows the evening flow out of the centre.

For a prompt, [start the demo with Python](../../README.md#add-python) and open **docstrings** under **marimo**. Choose **Run document**. The last cell asks for a word, and the pane beside the Notebook view switches to **Inputs**. Enter `iterator` under **Pending prompts** and choose **Send**. The cell lines up every place the standard library's docstrings use the word. For a composite prompt, run **members.mori**, then open **checkout.mori** and choose **Run document**. Its `wage` cell asks for the hourly cost of a till. Enter `31` and choose **Send**, and the staffing table prices each till count at $31 an hour.

Each host declares its source parameters, cell languages, and SQL spans in [`mori.syntax`](../../packages/@mori-protocol/extensions/syntax/spec.md), and the app reads every host through that record.

| Host       | Source parameters                                           | Live bindings         | Prompts          |
| ---------- | ----------------------------------------------------------- | --------------------- | ---------------- |
| SQL        | A parameter cell, such as `growth = 0.08`                   | None                  | None             |
| JavaScript | Each literal of a cell that only assigns literals           | `mori.live` cells     | None             |
| Composite  | Each cell as its engine reads it                            | Its engines' bindings | Python `input()` |
| Mojo       | Each top-level `var` whose value is one literal             | `mori.live` cells     | None             |
| Lua        | Each literal of a cell that only assigns literals           | `mori.live` cells     | None             |
| R          | Each literal of a cell that only assigns literals           | `mori$live` cells     | None             |
| Malloy     | Each `given:` whose default is one literal                  | None                  | None             |
| Hurl       | Each `variable: name=value` line                            | None                  | None             |
| marimo     | By the marimo convention, a cell that only assigns literals | None                  | Python `input()` |

Stock marimo keeps the values of its UI elements, such as `mo.ui.slider`, in its own kernel. The host protocol at the pinned revision carries their rendered HTML in outputs and an `update` to a variable's revision when one changes, and has no object that lists the elements and no operation that sets a value. Change a marimo UI element in marimo's own editor, and the Notebook pane shows the dependent results it reran.

## Pages

| Route                                               | Shows                                                                                                                                                 |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                                                 | The connected hosts with their documents, runtime state and attached clients. On the gateway machine, **Add host** registers a host by URL and token. |
| `/source/:source?panes=database,notebook&cell=<id>` | A file-backed document on a discovered host, with both panes and the selected cell.                                                                   |
| `/h/:host/n/:notebook`                              | A document on the current host connection.                                                                                                            |
| `…&view=canvas&sheet=inputs`                        | The view a phone shows, and the one in a sheet over it. A wide window shows `panes`.                                                                  |
| `…&at=database:<relation>`                          | The relation open in the Database view, by its quoted name such as `"main"."trips"`. On a phone, Back returns to the list of relations.               |

Open a file-backed document on a discovered host, then bookmark the `/source/…` address. The bookmark restores the pane order and cell selection when the host restarts at the same API URL. The tab needs a gateway session. JavaScript, SQL scratch, and composite documents served by `mori serve` keep their bookmarks through the host's atomic saves when the host and gateway share the discovery state directory.

If the document is moved, deleted, or replaced outside its host, the bookmark reports **Document unavailable**, even when the replacement has the same text. Hosts that publish the standard catalog alone, including marimo, also need a fresh bookmark after a save that replaces the file. [How the gateway resolves a bookmark](../../packages/@mori-gateway/README.md#http-api) Choose **All hosts** and open the current document to get its address. If the host still shows the previous file, restart it so it indexes the replacement. A `/h/…` link identifies one host connection and can expire when that host stops.

When the host of an open document stops or cannot be reached, the document stays on screen and you can go on typing. The header says **Reconnecting…**, or **Host stopped** once its process is gone, and what would reach the host waits. A document with a bookmark opens again by itself when its host is back, with the code you typed still in its cells. If the document is gone by then, or someone deletes it while you have it open, the page lists the code you had not sent, with a button to copy it.

Typed code also survives a reload and a crash of the tab. Each tab keeps its own drafts until the code is sent or discarded, so two tabs can hold different drafts of one cell. When a tab closes with unsent code, the next tab that opens the document lists that code above its panes, where **Put it back** returns it to its cell, **Copy** copies it, and **Discard** drops it. One tab at a time offers it, and the browser drops it after thirty days. The app asks before the page closes while the browser refuses to store drafts, and also on a page served over plain HTTP from another machine, where a browser can't tell a closed tab from an open one.

Open a document by name, or choose a specific view from its row menu. The default layout pairs Notebook with Database when a document offers a database catalog, with Inputs when it exposes bindings or a pending prompt, and with Graph otherwise. An explicit `panes` selection follows a switch to another document when those views apply. The header says whether the document has reached storage and offers **Save** when the host permits `notebook.save`. The runtime menu starts, interrupts, restarts, and stops the runtime, and Interrupt is available whenever the runtime is ready. **Run document** starts the initial run. **Run stale** runs the stale cells, those that never ran, were cancelled, are outdated, or lost their values with an ended runtime, and leaves out the cells a manual cell holds. Both use the live snapshot, and start the runtime when the host permits it. Avatars list the attached browsers, CLIs, and agents, and the header shows the latest custom events once a client sends any.

The launcher lists connected hosts and their documents. Filter by host, document name, or path. A Lua host carries the Lua mark, and a composite document shows the engines it publishes in its catalog.

### On a phone or a tablet

A window up to 760 pixels wide, or a phone on its side, shows one view at a time. The bar at the bottom switches views: the ones in the document's `panes` come first, and **More** lists those without a tab. On its side, a phone has the same tabs in a rail. The header keeps the document's name, which opens the list of documents, its state, **Save** while there are unsaved changes, and **Run**. The runtime's actions are in the **Document actions** menu. Header and bar slide away while you scroll down and return when you scroll up or open another view.

**Inputs** opens as a sheet over the current view, so a chart stays in sight while you change its input. Drag the sheet up to fill the window or down to close it. Menus and dialogs are sheets too. A swipe down, **Escape**, or the system's Back gesture closes the one on top, and the next Back returns to the previous view.

The view you choose on a phone goes into `view` in the address and leaves `panes` alone. The same address opens the document's panes on a desktop, and an agent's `workspace_read` reports both. When you come back to a view, it scrolls to where you left it.

In a wider window, drag the line between two panes to size them, or focus it and press the arrow keys. A pane pushed under 140 pixels folds away. Tap the grip at the edge, or press **Enter** on the line, to bring it back. Sizes last until you reload the page.

To keep mori on a home screen, open it over HTTPS or on the gateway machine and choose the browser's **Install** or **Add to Home Screen**. The installed app starts without a session, so paste the launch link the gateway printed into its first screen. The app has no service worker and needs its gateway to answer.

On a phone the launcher shows the four documents you opened last in this browser before its list of hosts. Tap a host to fold its documents away. A filter also searches folded hosts.

### Manage documents

Choose **Import data** on an import-enabled SQL host card to open a data file as a document. Select **File** for a local file or **URL** for a file the browser can fetch. The source server must allow cross-origin reads from this page. The dialog lists the file types and the size limit the selected project declares, up to 16 MiB for a SQL host. [Enable imports on a SQL host](../@mori-cli/README.md#enable-browser-imports)

Choose **Join data** on a SQL host card to query two project data sources in one document. Select two sources served by the same engine. The Database pane shows their read-only tables, and the document includes an editable join query. [Join two data sources](../@mori-cli/README.md#join-project-data)

Choose **New document** on a host card or in the workspace’s **Document actions** menu. Choose a project, then enter a path relative to the project root. A project with no root asks for a name. The host opens the new document once it accepts the request.

The document menu offers **Rename document** when the host allows it. **Name** changes the displayed label. For a file-backed document, change **Path** to rename or move the file under the same project. The host refuses an existing destination. A file-backed document may take its label from the filename when the host rediscovers it. **Close document** returns to the launcher and leaves the document in the host catalog. **Delete document** asks for confirmation before sending the host’s delete operation.

**Duplicate document** copies the host’s current document into the same project, preserving cell order, source and settings. The new document starts with its own runtime. A host must expose every cell’s source, and app settings must be empty because the standard host protocol has no app settings write operation. File-backed copies are saved before opening. If the host creates the destination and then refuses an edit or save, the dialog links to the destination so you can inspect it.

## Views

| Id          | View                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `notebook`  | The document's cells in order, outputs first, with each cell's code highlighted by Shiki and edited in place. A cell whose author sets `hide_code`, or that displays prose, a table, a chart, or an image, folds its code. The eye in a cell's toolbar shows or hides its code, and it stays in view on a cell whose code was hidden. A thin gutter carries each cell's state and a handle that moves it, and hovering a cell shows its code, run, and action buttons. ⌘↵ or ⇧↵ saves a draft and runs the cell, and Esc discards it. A cell that only binds numbers gets − and + controls, a cell that defines a live value shows its control, and a waiting cell shows its prompt. |
| `graph`     | Cells in dependency layers, colored by state. Selecting a cell lights the cells it reads in pine and the cells that read it in seafoam. A narrow pane draws one column, each cell below what it reads, with the edges beside it.                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `runs`      | The cells that need a run, grouped by why: from an earlier session, runtime ended, code changed, a value bound again or updated, never ran, and last the cells that wait for a manual cell you run. Each row names the change that started it and the cells it passed through, and runs that cell. Below them, recent runs as timelines of their executions. A composite run shows one lane per engine segment the host reports, with the values each engine received and how long each took. Active runs can be cancelled.                                                                                                                                                          |
| `database`  | The database's schemas and relations. Choosing a relation shows its live rows under **Data**, with **Columns** and **Definition** one tab away, and **Preview rows** runs a 100-row query.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `results`   | Cell outputs, with tables that fill the pane. Tables scroll continuously and offer search, column distributions, filters, sorting, resizable columns, a row inspector beside or under the grid, and downloads.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `canvas`    | Every cell's live output on an infinite canvas, joined by the names that flow between cells. Arrange the cells in dependency layers down or across, in a lane per engine, in reading order, or freely by dragging, and compose chosen outputs into frames. Selecting a node selects the cell in every pane, and Enter opens it in the Notebook view.                                                                                                                                                                                                                                                                                                                                 |
| `inputs`    | Source parameters, live bindings, and pending execution prompts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `variables` | Bound names with types, previews, and revisions, under the selected cell: its engine, state and execution, what it defines and reads, how many cells it depends on and how many depend on it, and each revision its execution read, back through the executions that produced them, with links to those cells. A read that crossed engines in a composite document names the transfer that carried it, and a link shows its source and the sample each reader got. Select the cell in Bound by to highlight it across panes. A row flashes when a run replaces its value.                                                                                                            |

A view is a component built on [`@mori/view`](../../packages/@mori-view/README.md). [main.ts](src/main.ts) registers the views the panes offer:

```ts
const views = [
  notebook,
  inputs,
  results,
  canvas,
  database,
  graph,
  runs,
  variables,
] as const;
const Web = App.make<View.Requirements<(typeof views)[number]>>(views);
```

### Canvas

The Canvas view places every cell on an infinite canvas with the output the Notebook view shows, such as its table, chart, or prose, and keeps the outputs live as the document runs. Drag empty space, hold Space, or scroll with two fingers to pan, and pinch or hold ⌘ or Ctrl while scrolling to zoom toward the pointer. **Zoom to fit** (⇧1) frames every cell and **Zoom to selection** (⇧2) frames the selected one. Arrow keys move between cells along the graph, Enter opens the selected cell in the Notebook view, and Escape clears the selection. A right click or the Menu key lists what a card offers, such as **Zoom to card** and **Pick for a frame**.

On a touch screen, one finger pans from anywhere and two pinch around the point between them. A tap selects a card, and in an overview too small to read it also goes there. A double tap goes to a card and back, and a long press opens its menu. A card moves under a finger only while it is selected.

A canvas too large to read at once opens on the selected card, or else the first that has something to show. In a narrow pane one control at the bottom shows every card, steps through the cards in document order, and opens a menu with the arrangements and frames.

Tables, charts, and HTML outputs load as the camera comes near them. Until then a card says what it holds, such as `2,000 rows · 7 columns`. When more than 24 of them are on screen, or below 12% zoom, every card shows its name and that summary.

The toolbar arranges the cells. **Down** and **Across** draw dependency layers, so each cell sits after the cells it reads and edges pass between nodes rather than over them. **Engines** gives each engine of a composite document its own lane with the layers aligned, so an edge between lanes is a transfer. **Document** lays the cells out in reading order. **Free** keeps the arrangement on screen and lets you drag nodes, with alignment guides, and Shift-click or Shift-drag selects several to move together. Moving a node in another arrangement switches to Free.

A frame composes chosen outputs into a view of their own. Select cells with Shift and choose **Frame**, or open **Spec** and describe the frames as JSON. A layout is a cell name, `{ "cell", "width" }`, or a `row`, `column`, or `grid` of layouts:

```json
{
  "frames": [
    {
      "title": "What the conference costs",
      "layout": {
        "row": [
          { "cell": "travel", "width": 620 },
          { "column": ["journeys", "verdict"] }
        ]
      }
    },
    {
      "title": "Coffee",
      "layout": { "grid": ["break_order", "supplies", "badge"], "columns": 2 }
    }
  ]
}
```

Frames sit to the right of the cells and follow every arrangement, and in Free they stay where you drag them. A frame's place can also be relative to the cells or another frame, such as `{ "right_of": "cells" }` or `{ "below": "frame:costs" }`, which keeps it beside them in every arrangement. A frame you write without an `id` gets one from its title. The arrangement, the free positions, and the frames are the document's canvas, kept in its app config under `mori.canvas`, so every browser and agent on the document sees a change at once and `notebook.save` writes it with the document. A document on a host that keeps no mori app config, such as `marimo edit`, keeps its canvas in `layouts/<notebook>.canvas.json` beside its file, which the gateway reads and writes, and every browser and agent picks up a change within two seconds. A document with neither arranges for your view alone, and the toolbar says so. While that file or its host does not read, the canvas keeps what it last showed, takes no changes, and names the reason in the toolbar until a read succeeds. Each browser keeps its own pan and zoom per document. [The canvas contract](../../packages/@mori-protocol/config/canvas/spec.md) A change you make reaches the document even if you close the pane or open another document right away, and one whose write gets no answer goes again until the host takes it. The tab keeps changes on their way through a reload too.

Each parameter button submits a run with the cell revision the host accepted. A number, a switch or a live input keeps the last value you set through a reload, and sends it in order after the ones before it. Text typed into an input counts once you choose **Apply**. A number out of the control's range stays in its field, which names the range, until you correct it or press Esc. While a cell waits to rerun or runs, its previous output, console, and error stay in place, dimmed, until the new result arrives. A table keeps its column widths, scroll, and filters through a rerun that returns the same columns, and its earlier rows stay until the new rows load. An HTML output loads its new document behind the current one and swaps once it has sized itself. The Notebook, Graph, and Canvas views mark a cell with a short seafoam glow when it gets a new result, staggered by dependency layer. A name in the Variables view opens to its whole preview, its type, its revision and the cell that bound it. The Runs view groups the cells that need a run by reason as their state changes, and lists the recent runs. The latest run and the active ones are open and draw their executions as a timeline. Choose another run to open its timeline.

A cell whose first line names its engine, as the cells of a composite document do with `%%sql`, `%%python`, and `%%js`, shows that engine's logo beside its name in the Notebook view. A cell with SQL in its declared syntax opens in the SQL editor, which completes names, toggles comments, and runs a selection inside that SQL when the document's scratch code is SQL.

A draft in the Notebook view remembers the code it started from. If another client changes that code first, the edit fails, the cell shows **changed elsewhere**, and a line under the code offers both versions. **Use mine** replaces theirs, as running the draft again does, and **Use theirs** drops the draft. A new name or new settings for the cell are kept and refuse nothing. Drafts stay when you change a pane's view, close the pane, open another document, or reload the page. If another client deletes a cell you typed in, a notice at the foot of the notebook offers to add it back with your code, under its name and with its settings. An accepted edit runs the revision it wrote and saves that document on hosts that permit `notebook.save`. While the code is on its way the cell says **sending…** and takes no typing. If you reload the page meanwhile, the new page sends it again and shows the result as the old one would have, and the cell runs once. A run that waited more than two minutes is dropped with a notice, and code that waited more than three stays in its cell as a draft. If you stop or interrupt the runtime first, the new page saves the document and runs nothing.

HTML outputs, including the HTML marimo sends for `mo.md`, render in an iframe whose sandbox gives the document an opaque origin, so it can't read the page or call the gateway as the tab. A content security policy lets only the frame's own sizing script run, and loads images and fonts only from `data:` and `blob:` URLs. Links in an output open in a new tab, and marimo's interactive elements show a placeholder. SVG and other images render as `<img>`.

Drag a number horizontally to preview it. Release to commit, or press **Escape** to cancel. Click the number to type an exact value and press **Enter**, or focus it and use the arrow keys. The commit uses the source version or binding revision observed when you started, so a competing change can invalidate the gesture.

In mori hosts, the Notebook view shows a preview of plain-text output above 16 KiB. Select **Download full text** to save the retained result.

### Move and edit cells

Drag a cell by the handle in its gutter. The cell lifts once the pointer moves a few pixels, a tall cell travels as a short preview, its neighbors slide aside to open the slot it would land in, and the Notebook view scrolls when the pointer nears the pane's edge. On a touch screen, rest a finger on the handle until the cell lifts, then drag. A finger that moves first scrolls the page. Press **Escape** during a drag to put the cell back.

From the keyboard, focus the handle and press **Space** or **Enter** to pick the cell up. **↑** and **↓** move it, **Home** and **End** take it to either end, **Space** or **Enter** drops it, and **Escape** or moving focus away puts it back. A screen reader hears each step. With the handle or the cell's name focused, **Alt+↑** and **Alt+↓** move the cell one place.

The new order shows at once and is sent as one `set_order` against the order the move started from, then saved when the host offers `notebook.save`. If another client reorders the document first, the host refuses the move, the cells slide back to the host's order, and a notice at the foot of the Notebook view offers **Try again**, which places the cell after the same neighbor in the current order.

The action menu opens from the **⋯** button in the cell's toolbar, or from a right click or long press anywhere on the cell outside its code. It runs the cell, adds a cell above or below, renames it, copies its code, disables or enables it, moves it, collapses its output in this view, and deletes it, offering only what the host permits. **Alt+⌫** on the handle or name deletes the cell. A deleted cell can be restored where it was with **Undo** in the notice that follows. The line under each cell, and above the first, adds an empty cell there. Without `notebook.edit`, cells have no handle and offer no edits.

On a phone, tap a cell's name to select it. Its handle appears beside the name, and a bar at the foot of the notebook shows or hides its code, adds a cell below it, opens its action menu, and runs it. While you type in a cell, the bar acts on that cell and rests on the on-screen keyboard.

### Show and hide code

Choose the eye in a cell's toolbar, or press **H** with the eye, the cell's name, or its handle focused. The eye stays in view while a cell's code is hidden. On a host that permits `notebook.edit`, hiding a cell's code writes its `hide_code`, so the saved document and other clients follow, and showing it clears the setting. A table, chart, or prose folds its code without the setting, so showing that code holds in this view. Without `notebook.edit`, every choice holds in this view. **Show all code** and **Hide all code** above the first cell change every cell in this view.

### Complete SQL names

In a DuckDB or SQLite cell, type a prefix or press **Ctrl+Space** to open completions. Use the arrow keys to choose a match, **Tab** or **Enter** to insert it, and **Escape** to dismiss the list.

```sql
WITH totals("net amount") AS (SELECT 42)
SELECT result."net amount"
FROM (SELECT * FROM totals) AS result;
```

After typing `result.`, the editor offers `"net amount"`. It reads column lists and projection names in the current query, and expands wildcards when their columns are known. Give computed output columns an `AS` alias to make their names available for completion. The editor also uses the database catalog, which refreshes after a run and includes temporary views in the current SQL session. [Temporary relation lifetime](../../packages/@mori-sql/README.md#temporary-relations)

### Browse a table result

A table shows its rows under a header and one caption line with the row count,
**Search rows**, and **Table actions**. Scroll inside the grid to read more rows.
The header stays visible and the grid loads nearby rows on demand. A narrow table
keeps its first column in view, and a wide one its row numbers. To reach a
row, choose the visible range in the caption, such as `1–11`, type a one-based
**Jump to row**, and press **Enter**. Changing the search, filters, sort, or
visible columns returns to the first row. Row numbers refer to the current
filtered order.

| Part of a column header | Action                                                                                                                                                                                                                                                                                              |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name                    | Choose it to sort ascending, then descending, then unsorted. **Shift** adds the column as a further sort key.                                                                                                                                                                                       |
| Type glyph              | `123` integers, `1.2` decimals and floats, `Aa` text, `T/F` booleans, a calendar for dates, and a clock for times. Hover the name for the exact type.                                                                                                                                               |
| Bars                    | When the result has more rows than the grid shows, the bars draw the column's distribution over the filtered rows, with its range or count of values under them. Hover a bar to read its value and row count, and select it to filter by that value or range. Select it again to remove the filter. |
| Chevron                 | Opens the column panel: sort, the column's rows, distinct values, nulls, minimum and maximum, its full histogram or most frequent values, a filter with an operator and a value, and **Hide column**. On a touch screen, a tap anywhere on the header opens the panel.                              |
| Trailing edge           | Drag it to resize the column, or double-click it to fit the widest value in view. Widths last until the table reloads.                                                                                                                                                                              |

Each filter shows as a chip in the caption, and a hidden column adds a
`1 column hidden` chip. Choose a chip to remove it, or **Clear all** to reset the
search, filters, and columns.

Numbers align right with digit grouping. Integer columns named like `id`, `*_id`,
or `year` keep their digits ungrouped, and floats show up to three decimals. A
`number` column from the JavaScript, Lua, Malloy, or Python host reads as integers
when its loaded values are whole, and as floats otherwise. Null
shows as a muted _null_, and an empty string as `""`. A timestamp column whose
loaded values all fall at midnight shows dates. A cell shows each line break in
its value as ↵. Copy and export keep the original value.

Double-click a cell, or press **Enter** in the grid, to open the row inspector
under the grid. In the Results pane it docks beside the grid when the pane is wide.
It lists every column of the row with its full value, and offers **Copy value**,
**Only this value**, and **Exclude** for the active column. On a touch screen, a
tap on a cell opens the inspector.

**Tab** reaches the visible range, **Search rows**, **Table actions**, and then
the grid as one stop. In the grid the arrow keys move an active cell across the
column headers and the rows, and a screen reader reads each header's name, type,
sort, and filter.

| Keys in the grid                 | Action                                                                                                                |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Arrow keys, **Home**, **End**    | Move between the headers and cells. **Ctrl** or **Command** with **Home** or **End** moves to the first or last cell. |
| **Page Up**, **Page Down**       | Scroll by one viewport.                                                                                               |
| **Enter**, **Space** on a header | Sort ascending, then descending, then unsorted. **Shift** adds the column as a further sort key.                      |
| **Enter**, **Escape** on a row   | Open or close the row inspector. **Escape** then clears the row selection and closes **Selection SQL**.               |
| **Space** on a row               | Select the row. Choosing a row number does the same.                                                                  |
| **Ctrl+A** or **Command+A**      | Select the loaded rows in view.                                                                                       |
| **Ctrl+C** or **Command+C**      | Copy the selected rows as TSV, or the active cell when no rows are selected.                                          |
| **S**, **Shift+S**               | Sort by the active column, or add it as a further sort key.                                                           |
| **F**, **Alt+↓**                 | Open the active column's panel. **Escape** closes it and returns to the grid.                                         |
| **/**, **G**                     | Search rows, or jump to a row.                                                                                        |

With rows selected, the caption shows their count with **Copy rows** and
**Clear**.

### Run C++ as you type

A C++ cell runs with every key that leaves its code whole, and the cells below follow. Broken code keeps the last good result. When you pause, a line under the cell says what is wrong and where, and it goes once the code works. The document has every version that worked, and the app saves it a second after you stop.

Code that works but would stop another cell, as when you rename a variable it reads, waits until you leave the cell. Then you can mend the other one.

### Preview a DuckDB draft as you type

In a DuckDB SQL editor, select **Live preview** or press **Ctrl/Cmd+Shift+Period**.
Try `SELECT 42 AS answer`. The preview updates after you pause typing. The draft
stays in the editor and the cell keeps its last run result. Press the same shortcut
again or **Ctrl/Cmd+Period** to stop. Running a cell through the editor also turns
live preview off.

Live preview evaluates a single query in a separate read-only DuckDB connection. It
reads committed database tables and views, including attached relations. Run the
cell to use document parameters or temporary relations from its execution session.
If a temporary relation shadows a catalog name, the preview reads the catalog
relation. The preview shows up to 100 rows and 32 columns. DuckDB can scan more rows
to answer the query, so the host requests interruption after two seconds.

### Turn a table selection into SQL

Set the visible columns, search, column filters, and sort in a DuckDB or SQLite
result. Choose **Table actions**, then **Selection SQL** to see the SQL for all matching rows. **Copy SQL**
copies the displayed statement. **Add query cell** inserts a cell with that
statement into the document, where you can edit and run it. In a composite
document the new cell is a `%%sql` cell.

The statement reads the live source in the same document. SQLite statements
can use Mori's text matching functions. A changed source can produce different
rows or a different order for ties. For a fixed result, download the rows.
**Table actions** lists **Selection SQL** for the results that a query can select
again. It leaves out results such as `INSERT … RETURNING` and queries that call a
function the engine does not mark deterministic, such as `random()` or `now()`.
Once the source changed, as after a restart, the panel says why and offers
**Export snapshot**, which opens **Table actions**. The download reads the rows
retained by the original execution.

### Export table results

Choose **Table actions**, then **Download CSV**, **Download TSV**, or **Download JSON**. DuckDB and SQLite results retained by the host also offer **Download Parquet**. The file
contains every row matching the current search and filters, in the displayed sort
and column order. An empty selection produces a file with the selected columns and
zero rows. Choose **Cancel export** to stop a pending download.

Browsers with a save picker stream the export to your chosen local file. When the
app shows a download link, select it to save the finished file. The download link
supports exports up to 64 MiB. [Parquet column types](../../packages/@mori-sql/README.md#parquet-export)

#### JSON file format

A JSON export contains ordered `columns` and positional `rows`. Each cell keeps
its JSON type: numbers stay numbers, nulls stay `null`, and structs and lists become
objects and arrays. Pair each cell with its column by index so duplicate or empty
column names survive. For example, two columns named `value` can contain an
integer and an empty string.

```json
{
  "columns": [
    { "name": "value", "type": "INTEGER" },
    { "name": "value", "type": "VARCHAR" }
  ],
  "rows": [[42, ""]]
}
```

When the column names are unique, build one object per row:

```js
const records = rows.map((row) =>
  Object.fromEntries(columns.map(({ name }, i) => [name, row[i]])),
);
```

| Source value                                                       | JSON representation                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SQL NULL or a missing record field                                 | `null`                                                                                                                                                                                                                                                                      |
| Text, including the empty string                                   | JSON string                                                                                                                                                                                                                                                                 |
| Boolean, safe integer, or finite float                             | JSON boolean or number. SQLite stores boolean expressions as integers.                                                                                                                                                                                                      |
| Native integer outside ±9,007,199,254,740,991                      | `{"$mori":"integer","value":"9007199254740993"}`                                                                                                                                                                                                                            |
| DuckDB exact decimal                                               | `{"$mori":"decimal","value":"123.4500"}`. Interpret the string at the scale in the column type.                                                                                                                                                                             |
| SQLite REAL with an integer value                                  | `{"$mori":"real","value":1}`. This distinguishes REAL `1.0` from INTEGER `1` even when a column mixes storage classes.                                                                                                                                                      |
| Nonfinite float                                                    | `{"$mori":"float","value":"Infinity"}`, with `"-Infinity"` and `"NaN"` for the other values                                                                                                                                                                                 |
| SQL binary data or an in-memory byte array                         | `{"$mori":"bytes","value":"00ff"}`, with lowercase hexadecimal bytes                                                                                                                                                                                                        |
| DuckDB struct, list, or array                                      | JSON object for a struct and JSON array for a list or array. The same encodings apply to nested native values.                                                                                                                                                              |
| DuckDB map, union, or variant                                      | Map entries are ordered `[key,value]` pairs. A union carries `tag` and `value`. A variant with a reported native type carries `type` and `value`.                                                                                                                           |
| DuckDB dates, times, timestamps, intervals, UUIDs, and bit strings | Strings in the source type's text representation, such as `"2026-01-01"` for a DATE and `"2026-01-01 00:00:05"` for a TIMESTAMP                                                                                                                                             |
| DuckDB JSON column                                                 | Embedded JSON with the source number tokens preserved. Use a parser that retains number precision when reading large numbers inside a JSON column. A JSON literal null or an object with its own `$mori` field is wrapped with tag `json` and the original JSON in `value`. |

For SQLite, the schema shows the declared type when one exists. The exported
cell comes from its actual storage class. For Arrow results, decimal and
temporal values use strings and binary values use hexadecimal strings, with
the Arrow type in the schema. Inline CSV and TSV supply strings and nulls.
In a JavaScript record or inline JSON object, an own `$mori` field is escaped
as `{"$mori":"object","value":[[key,value],…]}`. Decode each pair to recover
the original field.

## Develop

Build the app and start a gateway at a free loopback port. Allow the origin Vite will serve.

```sh
bun setup
bun run --cwd apps/@mori-web build
bun apps/@mori-cli/src/main.ts web --port 0 --print-launch-link --public-origin http://localhost:5173
```

In a second terminal, set `MORI_GATEWAY_URL` to the printed `http://127.0.0.1` origin with its port. Use the address before `/#key=…`.

```sh
MORI_GATEWAY_URL="http://127.0.0.1:<gateway-port>" bun run --cwd apps/@mori-web dev --host localhost --port 5173 --strictPort
```

Vite prints the target it uses for `/api`. Open the printed launch link for `http://localhost:5173` to use the app with hot reload.

### What a first visit loads

The build writes three things into `index.html` before the app: a shell in the app's own classes that shows the parts of the page that never change, the files the address needs, and [boot.ts](src/boot.ts), which sends the first requests while those files load. The app takes their answers through [Early.ts](src/Early.ts). The launcher loads no host protocol, no menus and no view. A document's code comes with [Documents.ts](src/Documents.ts), and the launcher fetches it into the browser's cache once it is idle.

[load.json](../@mori-cli/tests/load.json) records the scripts each page loads in Brotli kilobytes. A test fails and names the scripts that grew when a page passes its record by three percent. Record a deliberate change from the repository root:

```sh
MORI_RECORD_LOAD=1 bunx vp test run --project browser apps/@mori-cli/tests/Load.browser.test.ts
```

To measure a running gateway on a slowed phone, pass its launch link and the documents to open:

```sh
bun run --cwd apps/@mori-cli load '<launch link>' coffee.mori city_bikes.duckdb
```
