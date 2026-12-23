# @cell intro
# # Driving a host over HTTP
#
# Every host in this demo speaks the [marimo host protocol](https://github.com/marimo-team/marimo/blob/main/protocols/host/spec.md),
# and each of its operations is one HTTP request. This document takes a
# document on the JavaScript host through its whole life with plain requests:
# it creates the document, writes two cells, starts a runtime, runs a cell,
# reads the value the cell bound, and deletes the document again.
#
# The demo passes the JavaScript host's API as `js_api` and its token as the
# secret `js_token`, so the token never shows in a request, a value, or an
# error. Every step but **value** changes the host, so it waits until you run
# it. Run them in order, and open the JavaScript host beside this document to
# watch the new document appear, run, and go. `name` names the document, with a
# unique suffix so a second walk never meets the first.

# @cell create
POST {{js_api}}/notebooks
Authorization: Bearer {{js_token}}
Idempotency-Key: {{newUuid}}
[Options]
variable: name="tour"
{"project_id": "js", "path": "{{name}}-{{newUuid}}.js"}
HTTP 201
[Captures]
notebook: jsonpath "$.id"
[Asserts]
jsonpath "$.operations" includes "runtime.run"

# @cell write-note
# **write** adds two cells in one edit, which the host applies whole or not at
# all. The answer carries each cell's `etag`, which **run** sends back so the
# host runs `sentence` only while its code is still what this edit wrote.

# @cell write
POST {{js_api}}/notebooks/{{notebook}}/edits
Authorization: Bearer {{js_token}}
Idempotency-Key: {{newUuid}}
{"changes": [
  {"kind": "create_cell", "cell": {"id": "words", "code": "const words = [\"written\", \"over\", \"HTTP\"];"}},
  {"kind": "create_cell", "cell": {"id": "sentence", "code": "const sentence = words.join(\" \");"}}
]}
HTTP 200
[Captures]
sentence_etag: jsonpath "$.cells.sentence.etag"

# @cell start-note
# A runtime starts in the background, so the host answers `202` with it
# `starting`. Asking again finds the same runtime, so **start** repeats the
# request until the runtime is `ready`.

# @cell start
PUT {{js_api}}/notebooks/{{notebook}}/runtime
Authorization: Bearer {{js_token}}
Idempotency-Key: {{newUuid}}
[Options]
retry: 50
retry-interval: 100ms
{}
HTTP 200
[Captures]
runtime: jsonpath "$.id"
[Asserts]
jsonpath "$.state.status" == "ready"

# @cell run-note
# **run** asks the host to run `sentence`, which first runs `words`. The run
# starts `queued`, and repeating a request with the same `Idempotency-Key`
# returns the run as it is now without running it again, so the second request
# repeats until the run has completed. Then it asks for `sentence` under a
# revision it knows is wrong: the host answers `412` and names the revision
# `sentence` holds.

# @cell run
POST {{js_api}}/notebooks/{{notebook}}/runtime/runs
Authorization: Bearer {{js_token}}
Idempotency-Key: {{run_key}}
[Options]
variable: run_key={{newUuid}}
{"cells": [{"id": "sentence", "etag": "{{sentence_etag}}"}]}
HTTP 202
[Captures]
run: jsonpath "$.id"
[Asserts]
jsonpath "$.runtime_id" == "{{runtime}}"

POST {{js_api}}/notebooks/{{notebook}}/runtime/runs
Authorization: Bearer {{js_token}}
Idempotency-Key: {{run_key}}
[Options]
retry: 50
retry-interval: 100ms
{"cells": [{"id": "sentence", "etag": "{{sentence_etag}}"}]}
HTTP 202
[Asserts]
jsonpath "$.id" == "{{run}}"
jsonpath "$.state.status" == "completed"
jsonpath "$.state.outcome.kind" == "succeeded"

GET {{js_api}}/extensions/mori.value/notebooks/{{notebook}}/value
Authorization: Bearer {{js_token}}
[Query]
name: sentence
execution_id: unknown
update: 0
HTTP 412
[Captures]
bound_by: jsonpath "$.variable.revision.execution_id"
update: jsonpath "$.variable.revision.update"

# @cell value
GET {{js_api}}/extensions/mori.value/notebooks/{{notebook}}/value
Authorization: Bearer {{js_token}}
Accept: application/json
[Query]
name: sentence
execution_id: {{bound_by}}
update: {{update}}
HTTP 200
[Captures]
sentence: jsonpath "$"
[Asserts]
header "Mori-Capture" == "sample"

# @cell leave-note
# **stop** ends the runtime, and **delete** removes the document. A document
# with a runtime refuses to go with `409 conflict` while the runtime stops, so
# **delete** repeats until the host answers `204`.

# @cell stop
DELETE {{js_api}}/notebooks/{{notebook}}/runtime
Authorization: Bearer {{js_token}}
Idempotency-Key: {{newUuid}}
HTTP 202
[Asserts]
jsonpath "$.id" == "{{runtime}}"

# @cell delete
DELETE {{js_api}}/notebooks/{{notebook}}
Authorization: Bearer {{js_token}}
Idempotency-Key: {{newUuid}}
[Options]
retry: 50
retry-interval: 100ms
HTTP 204
