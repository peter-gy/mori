# @cell intro
# # When requests go wrong
#
# Each cell shows one way a request fails. The response still shows beside
# the error, so you can see what the server said.

# @cell missing
GET {{api}}/products/99
HTTP 200

# @cell unavailable
GET {{api}}/status/503
HTTP 503
[Asserts]
jsonpath "$.message" contains "503"

# @cell wrong
GET {{api}}/catalog
HTTP 200
[Asserts]
jsonpath "$" count == 20

# @cell timeout
GET {{api}}/slow
[Query]
ms: 5000
[Options]
max-time: 1s
HTTP 200

# @cell slow
# **wait** takes fifteen seconds. Run it and cancel the run: the request stops at once.

# @cell wait
GET {{api}}/slow
[Query]
ms: 15000
HTTP 200
