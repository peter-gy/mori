# @cell intro
# # Ember Roasters, signed in
#
# This notebook signs in to the roaster's API, reads the catalog, and manages one
# order. Reads such as `GET /catalog` rerun whenever what they read changes. Writes
# such as `POST /orders` change the shop, so they wait until you run them.
#
# Run **login** first. The password comes from the host as the secret
# `api_password`, so it never shows here, in a variable, or in an error.

# @cell login
POST {{api}}/login
{
  "username": "ada",
  "password": "{{api_password}}"
}
HTTP 200
[Captures]
token: jsonpath "$.token"
[Asserts]
jsonpath "$.user" == "ada"
cookie "session" exists

# @cell me
GET {{api}}/me
Authorization: Bearer {{token}}
HTTP 200
[Asserts]
jsonpath "$.role" == "buyer"

# @cell catalog
GET {{api}}/catalog
HTTP 200
[Captures]
catalog: jsonpath "$"
[Asserts]
jsonpath "$" count == 18

# @cell pick
# ## Place an order
#
# **order** buys `quantity` bags of the product in `product`. Change either
# value and the request waits for you, because running it takes stock.

# @cell order
POST {{api}}/orders
Authorization: Bearer {{token}}
[Options]
variable: product=2
variable: quantity=3
{
  "product_id": {{product}},
  "quantity": {{quantity}}
}
HTTP 201
[Captures]
order_id: jsonpath "$.id"
[Asserts]
header "Location" startsWith "/orders/"
jsonpath "$.status" == "placed"

# @cell status
GET {{api}}/orders/{{order_id}}
Authorization: Bearer {{token}}
HTTP 200
[Asserts]
jsonpath "$.quantity" isInteger

# @cell roast
PATCH {{api}}/orders/{{order_id}}
Authorization: Bearer {{token}}
{"status": "roasting"}
HTTP 200
[Asserts]
jsonpath "$.status" == "roasting"

# @cell orders
GET {{api}}/orders
Authorization: Bearer {{token}}
HTTP 200

# @cell cancel
DELETE {{api}}/orders/{{order_id}}
Authorization: Bearer {{token}}
HTTP 204
