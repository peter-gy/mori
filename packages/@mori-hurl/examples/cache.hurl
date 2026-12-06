# @cell intro
# # Validators and revalidation
#
# The catalog answers with an `ETag`, a `Last-Modified` date, and
# `Cache-Control: max-age=30`. mori shows when that lifetime runs out, which
# says the server's copy may have changed. Rerunning **check** asks the server
# with the validators **catalog** captured: a `304 Not Modified` means the copy
# is still the server's, without sending the catalog again.

# @cell catalog
GET {{api}}/catalog
HTTP 200
[Captures]
etag: header "ETag"
modified: header "Last-Modified"
[Asserts]
header "Cache-Control" == "max-age=30"

# @cell check
GET {{api}}/catalog
If-None-Match: {{etag}}
HTTP *
[Captures]
answer: status
[Asserts]
status toString matches /^(200|304)$/

# @cell since
GET {{api}}/catalog
If-Modified-Since: {{modified}}
HTTP 304

# @cell revalidate
# **restock** changes the catalog. Run it, then rerun **check**: the server
# answers 200 with a new `ETag`, because the copy **catalog** holds is old.

# @cell restock
POST {{api}}/graphql
```graphql
mutation { restock(productId: 13, quantity: 6) { stock } }
```
HTTP 200
