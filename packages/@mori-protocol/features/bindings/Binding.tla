------------------------------ MODULE Binding ------------------------------
EXTENDS Naturals, Sequences, FiniteSets

\* Two writers each capture one gesture. A delayed delivery and a replay may
\* arrive after the binding has changed or the runtime has been replaced.
CONSTANTS Writers, Values, InitialValue, MaxGeneration, Empty
VARIABLES runtime, ready, value, revision, request, receipt, applying, writes, answer

vars == <<runtime, ready, value, revision, request, receipt, applying, writes, answer>>
Record == [generation |-> runtime, revision |-> revision, value |-> value]
Snapshot == IF ready THEN Record ELSE Empty

Init ==
    /\ runtime = 1 /\ ready = TRUE /\ value = InitialValue /\ revision = 0
    /\ request = [w \in Writers |-> Empty] /\ receipt = [w \in Writers |-> Empty]
    /\ applying = Empty /\ writes = <<>> /\ answer = Empty

Capture(w, v) ==
    /\ ready /\ request[w] = Empty
    /\ request' = [request EXCEPT ![w] = [generation |-> runtime, revision |-> revision, value |-> v]]
    /\ UNCHANGED <<runtime, ready, value, revision, receipt, applying, writes, answer>>

Current(w) == /\ ready
              /\ request[w].generation = runtime
              /\ request[w].revision = revision

Dispatch(w) ==
    /\ applying = Empty /\ request[w] # Empty /\ receipt[w] = Empty
    /\ Current(w) /\ applying' = w
    /\ UNCHANGED <<runtime, ready, value, revision, request, receipt, writes, answer>>

Finish ==
    /\ applying # Empty /\ applying' = Empty
    /\ LET w == applying IN
       IF Current(w) THEN
          /\ value' = request[w].value
          /\ revision' = IF value' = value THEN revision ELSE revision + 1
          /\ writes' = IF value' = value THEN writes
                         ELSE Append(writes, [writer |-> w, generation |-> runtime,
                                              base |-> revision, value |-> value'])
          /\ receipt' = [receipt EXCEPT ![w] = [generation |-> runtime, revision |-> revision', value |-> value']]
          /\ answer' = [writer |-> w, record |-> receipt'[w]]
       ELSE /\ UNCHANGED <<value, revision, receipt, writes>>
            /\ answer' = Empty
    /\ UNCHANGED <<runtime, ready, request>>

Retry(w) ==
    /\ receipt[w] # Empty /\ answer' = [writer |-> w, record |-> receipt[w]]
    /\ UNCHANGED <<runtime, ready, value, revision, request, receipt, applying, writes>>

EndRuntime ==
    /\ ready /\ ready' = FALSE
    /\ UNCHANGED <<runtime, value, revision, request, receipt, applying, writes, answer>>

StartReplacement ==
    /\ ~ready /\ applying = Empty /\ runtime < MaxGeneration
    /\ runtime' = runtime + 1 /\ ready' = TRUE /\ revision' = 0 /\ value' = InitialValue
    /\ UNCHANGED <<request, receipt, applying, writes, answer>>

\* The last modeled runtime can end with undelivered gestures.
Retired == ~ready /\ applying = Empty /\ runtime = MaxGeneration /\ UNCHANGED vars

Next == \/ \E w \in Writers, v \in Values : Capture(w,v)
        \/ \E w \in Writers : Dispatch(w) \/ Retry(w)
        \/ Finish \/ EndRuntime \/ StartReplacement \/ Retired

WrittenBy(w) == {i \in 1..Len(writes) : writes[i].writer = w}
GenerationWrites(g) == SelectSeq(writes, LAMBDA item : item.generation = g)
AtMostOnce == \A w \in Writers : Cardinality(WrittenBy(w)) <= 1
CompareAndSet ==
    \A i \in 1..Len(writes) :
        LET actual == writes[i] expected == request[actual.writer] IN
        /\ actual.generation = expected.generation
        /\ actual.base = expected.revision

SnapshotMatchesAcceptedWrites ==
    LET current == GenerationWrites(runtime) IN
    Snapshot = IF ~ready THEN Empty ELSE
       [generation |-> runtime, revision |-> Len(current),
        value |-> IF Len(current) = 0 THEN InitialValue ELSE current[Len(current)].value]

OriginalReceipt ==
    IF answer = Empty THEN TRUE ELSE
    LET original == request[answer.writer] r == answer.record IN
        /\ r.generation = original.generation /\ r.value = original.value
        /\ r.revision = original.revision + Cardinality(WrittenBy(answer.writer))
=============================================================================
