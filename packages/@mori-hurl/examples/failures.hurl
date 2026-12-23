# @cell intro
# # When requests go wrong
#
# Each cell shows one way a request fails, against the demo's JavaScript host
# and against GitHub. The response still shows beside the error, so you can see
# what the server said.

# @cell missing
GET {{js_api}}/extensions/mori.value/notebooks/nb-0000000000000000/value
Authorization: Bearer {{js_token}}
[Query]
name: sentence
execution_id: unknown
update: 0
HTTP 200

# @cell wrong
GET {{github}}/repos/marimo-team/marimo
Accept: application/vnd.github+json
X-GitHub-Api-Version: 2022-11-28
Authorization: {{github_auth}}
HTTP 200
[Asserts]
jsonpath "$.license.spdx_id" == "MIT"

# @cell timeout
GET {{js_api}}/events
Authorization: Bearer {{js_token}}
[Options]
max-time: 2s
HTTP 200

# @cell stream
# A host's catalog is a stream of server-sent events that stays open for as long
# as the client listens, which is why **timeout** never gets its whole answer.
# **follow** listens without a limit of its own. Run it and cancel the run: the
# request stops at once. Left alone, it ends at the host's 30-second limit.

# @cell follow
GET {{js_api}}/events
Authorization: Bearer {{js_token}}
HTTP 200
