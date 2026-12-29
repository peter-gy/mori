# Principles of reactive documents

mori serves reactive documents in many languages over the marimo [host protocol](https://github.com/marimo-team/marimo/blob/main/protocols/host/spec.md), and shows them in views for people and agents. This page defines what a reactive document is, who owns each part of it, and the rules that decide where new behavior belongs.

Read it before you change a contract, add an extension, or write an engine or a view. The [protocol guide](protocol/guide.md) and [Write an engine](engines/guide.md) show the same ideas at work.

## What a reactive document is

A reactive document is a set of cells together with the results of running them. The cells are related by the names they share. In this JavaScript document, `total` reads two names that other cells define.

```js
// @cell price
const price = 4;

// @cell count
const count = 3;

// @cell total
const total = price * count;
```

Running `total` leaves `12`, along with a record of where it came from: the code that ran, and which values of `price` and `count` it read. Once somebody changes `price` to `5`, that record is enough to tell that `12` is outdated and that `count` is unaffected. The document is reactive because a change to one part says which other parts it reaches.

Five properties follow from this definition.

**It is an API.** A program reads the cells and results, asks for changes, runs cells, and follows what happens. A `.js`, `.cpp`, or `.mori` file is one way to store the cells.

**It exists without a runtime.** A runtime produces results. The cells can be read and edited, and the results a host kept can be viewed, while no runtime is there. An edit that changes what a cell does makes its kept result outdated at once, because telling so takes only the record of that result.

**It has one identity.** A document has one set of cells, at most one runtime, and one stream of events that describes them. A copy whose cells can go their own way, or a second runtime beside the first, is another document.

**It names no language.** Cells define names, read names, and show results. A document can hold SQL, C++, HTTP requests, or all of them, and the rules for what runs and what is outdated stay the same.

**It has no fixed appearance.** A column of cells, a canvas, a dependency graph, a table, a terminal listing, an image for an agent, and an exported file are views of one document. A view chooses what to show and how, and leaves the cells and results to the document.

### Names

The host protocol calls a reactive document a _notebook_, and calls its cells and their order the _document_. Code and wire names keep the protocol's words. The app and mori's prose say document for the whole.

| In mori's prose | In the protocol      | Meaning                                                                       |
| --------------- | -------------------- | ----------------------------------------------------------------------------- |
| document        | notebook             | The cells together with the results of running them                           |
| cells           | document             | The source, its order, and its settings                                       |
| runtime         | runtime              | The program that holds the live values and evaluates cells                    |
| run             | run                  | One cycle of work, from the cells somebody asked for to every cell they reach |
| execution       | execution            | One evaluation of one cell within a run, with its output and what it read     |
| value           | variable, `revision` | What a cell bound to a name. The revision changes whenever the value does     |

[README Terms](../README.md#terms) lists the words the app and the CLI use.

## Who owns what

Four parts work on a document. Each owns something, and meets its neighbor through a contract.

```text
client     drafts, selection, appearance
   |          marimo host protocol
host       cells, kept results, the order of changes, permissions
   |          Backend
runtime    live values, which cells a run evaluates
   |          Cells.Spec
engine     how one language reads and evaluates a cell
```

A **host** is a program that owns a document's shared state. It decides which requests to accept, puts changes in order, and publishes what happened. Any program can be a host by serving the protocol from its own storage, so mori runs one per engine, `marimo edit` is another, and no central process has to be running for either.

A **client** is a program that works with a document through its host. It reads the state, asks for changes, and follows what happens. The web app, an agent, `mori watch`, and a link cell that reads another document are all clients. They differ in purpose, and every one of them can both act and observe.

A **runtime** evaluates cells. A run names the cells somebody asked for, and the runtime adds the cells that dataflow requires. [`Backend`](../packages/@mori-core/src/Backend.ts) carries the host's commands down and the runtime's reports up. A report states what happened, and the host decides what becomes of it.

An **engine** knows one language. It says which names a cell defines and reads, evaluates the cell, and passes values in and out. [`Cells.Spec`](../packages/@mori-core/src/Cells.ts) is what it implements, and mori supplies the rest.

The parts nest. A composite document has one runtime, which passes each cell on to a host of the cell's engine. Its clients still see one document, one runtime, and one dependency graph.

## Operations, responses, and events

A client asks for something with an **operation**. The **response** goes to the caller alone. An **event** tells every client what happened, the caller included.

```text
client A                         host                         client B
   |  edit price, etag c3  ------>|                              |
   |<------  200, now etag c4     |                              |
   |<------  event: cell price    |    event: cell price  ------>|
```

Client A learns from the response that its edit was accepted, and learns the new state the way client B does. A client therefore needs one way to apply a change, whoever made it.

An accepted operation has been taken on, and what comes of it arrives as events. The answer to a run says that the run is queued, and the answer to an interrupt says that the host will stop the work. An operation whose purpose is the answer, such as reading a value, trying a cell, or finding an input, responds once it has it.

A stream begins with every record that exists, marks the end of that snapshot with `ready`, and goes on with changes. A client that lost its connection reaches the state a new client would see. The host may leave out steps in between, so nothing a client relies on may exist only in a passing event.

## Principles

### Give shared state one owner

Decide which program answers when two disagree. The host owns the cells, the results, and the position of a slider that everyone sees. A client owns the text somebody is still typing, the selection, and the scroll position. Code that keeps two copies equal shows that a value has two owners, so move the value to one of them.

### Publish facts and derive judgments

A host publishes a cell's code fingerprint, the code an execution ran, and the revisions it read. Whether the result is outdated follows from those, so each client works it out with [`Freshness.compute`](../packages/@mori-clients/src/Freshness.ts), also for a document that has no runtime. Which cells need a run follows as well, and [`Stale.read`](../packages/@mori-clients/src/Stale.ts) answers it for every client. A runtime chooses what to run from the same facts.

When clients cannot derive what they need, a fact is missing. Publish the fact, such as the `skipped` outcome of a cell whose parent failed, and let each client judge.

### Answer the caller, and tell everyone what changed

A page of a table, the text behind a capped output, and the input that gives a wanted result are answers to one question. They belong in the response, and no other client hears of them. The new position of a slider changes the document for everyone, so it is an event. A request itself is never an event, since others can only rely on what came of it.

### Keep permission apart from possibility

The operations a host lists say what a client may do. Whether it can be done right now follows from the state, such as a runtime that is still starting. Running a cell, running new code, and editing are separate permissions, so a client can hold one without the others. A list of operations describes a viewer, an editor, and an agent, and leaves no need for modes. An operation that does what others do needs their permission too: trying a cell edits it and runs it, so only a client that may do both may try.

### Name exactly what was read

A request says which version the client looked at. An edit carries the cell's etag, a commit to a binding carries the runtime and the revision, and a read of a value names the revision it wants. When that version is gone, the request fails with the current record, and the person or agent decides again. Replacing a version that the author never saw takes a request that says so.

Versions belong to single cells, so two people can edit different cells at once. When both edit the same cell, the second one sees what the first one wrote.

### Make a retry safe and a choice explicit

A response can get lost after the work was done. Every request that changes something carries a key, and the host answers a repeated key with the first answer, so sending it again does the work once. When a request needs a decision, such as saving over a file that another program changed, the host answers with the options and changes nothing until the client has chosen.

### Let a field answer one question

An etag says whether a cell is still the one a client read. A version says which of two records is newer. A fingerprint says whether a result came from the current code. One value for all three would call a result outdated after a cell was formatted. When a field needs a rule about how to read it, look for the second question in it.

### Keep unknown, missing, and empty apart

A name that nothing bound, a value that is empty, and a fact the host cannot establish are three answers. Give each its own form. `depends_on` records an unbound name as null, a table says `may-have-changed` when its host cannot tell whether it changed, and a client keeps a problem type it does not know as an `UnknownProblem` with everything the host sent.

### Claim only what was shown

Words shown to a person are part of the contract. A search for an input says `found` when a run with that input gives the result, and calls a value the most there is only after trying every input. When time runs out, it says so. The same holds for a run's outcome, a save, and an agent's summary.

### Keep trials private, and make alternatives documents

An engine that can take a run back may try code while somebody types, or run cells with other inputs to answer a question. A trial that is dropped leaves no value, record, or event of its own, and one that is kept becomes an ordinary edit and an ordinary run.

An alternative that somebody wants to see, compare, or share is another document, with its own cells, runtime, and stream. A client makes one from the operations every host offers: it creates a document, writes the cells and app settings of the first into it, and saves it, as [`Manage.ts`](../packages/@mori-view/src/Manage.ts) does.

### Give every language the same rules

The same document behaves the same way in every language. [`Graph.plan`](../packages/@mori-core/src/Graph.ts) decides which cells a run evaluates and `Graph.skip` which of them it leaves out, and the [plan](../packages/@mori-compose/src/Plan.ts) of a composite run follows the same rules across engines. An engine adds what its language alone knows, such as how names resolve and which cells change something outside the document.

[Planning.integration.test.ts](../packages/@mori-compose/tests/Planning.integration.test.ts) writes random documents in JavaScript, Lua, R, C++, Malloy, Hurl, DuckDB, SQLite, and as composite cells, and plays the same edits and runs on each. It expects the same cells to run, the others to be skipped for the same reasons, the same numbers to come out, and nothing to be stale once a client ran the stale cells. Mojo plays the written documents and shorter random ones, because each edit takes a compiler run.

### Let an ability follow from its function

An engine can do what it implements. One that supplies `trials` gets results while somebody types, and one that supplies `solve` lets a person move a result. The functions set the most a document can offer, and its permissions decide what it lists. An engine declares no ability in a second place that could disagree.

### Promise what an observer can rely on

State what a client may count on, and leave the method to the implementation. A client that reconnects reaches the current state, however the host gets it there. A fingerprint tells whether code is the same, whatever it is computed from. Test the promise from where it is observed, through operations, streams, and files.

### Keep the shared part small

Everything in the shared contract is work for each host and each client, also when it is optional. Add to it once existing records and operations cannot express the need, and keep an addition where its users are until somebody outside asks for it.

## Where new behavior belongs

Ask these questions in order and stop at the first yes.

| Question                                                 | Where it goes                                                   | Example                                            |
| -------------------------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------- |
| Can a client work it out from published facts?           | In the client                                                   | Whether a result is outdated                       |
| Does it concern one viewer?                              | In that client's own state                                      | Pan, zoom, and an unsent draft                     |
| Does it need cells or a runtime of its own?              | Another document                                                | An agent's version of an analysis                  |
| Does only the caller need the answer?                    | An operation that answers in its response                       | A page of a table                                  |
| Does every client need it, also one that connects later? | A record on the stream, or data inside the record it belongs to | A binding, or the columns of a table in its output |

Behavior that one language needs goes to that engine, and an operation only its host serves goes to the host's own extension, as `mori.sql` does. [Adding an extension](protocol/guide.md#adding-an-extension) lists the steps.

An extension is ready to be proposed for the host protocol when an independent host or client needs it and its shape has held in use.

## Pushing the protocol

mori exists to find out how far this model reaches. Each idea has to fit the principles, and a client that knows only the host protocol has to keep working with the same document.

| Idea                                     | How it fits                                                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Several languages in one document        | One runtime and one dependency graph, with values that cross between engines as immutable copies |
| Results while somebody types             | A private trial that becomes an ordinary edit and run once the code works                        |
| Moving a result to find its input        | A question answered to the caller, followed by an ordinary commit of the input                   |
| Documents that read other documents      | A link is a client of the other host and reads a value at one revision                           |
| Notebook, canvas, graph, and table views | Every view derives from one stream, and the canvas layout is kept with the document              |
| Agents beside people                     | An agent is a client with the same operations, etags, and permissions                            |

When an idea does not fit, look for the fact, the owner, or the document it is missing. An idea that still needs an exception is a sign that the model has reached a boundary, so write down which principle it breaks and what it showed.

## Before you finish a change

- Which program owns each value the change adds, and who can request a change to it?
- Can a client that connects now see the same state as one that was there before?
- What happens when the response is lost, the stream breaks, or somebody else changed the same thing first?
- Does the change work for a document without a runtime, or say plainly that it needs one?
- Does a client that knows only the host protocol still show the document correctly?
- Does the same document behave the same way in another language?
- Does every message say only what was established?
