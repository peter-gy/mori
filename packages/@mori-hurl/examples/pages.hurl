# @cell intro
# # Walking a paginated list
#
# `/products` answers one page at a time and names the next page in the
# `X-Next-Page` header. Each cell captures that header, so the next cell
# requests the page after it. Change `per_page` and every page refetches.

# @cell first
GET {{api}}/products
[Query]
page: 1
per_page: {{per_page}}
[Options]
variable: per_page=6
HTTP 200
[Captures]
total: header "X-Total-Count" toInt
second_page: header "X-Next-Page" toInt
[Asserts]
jsonpath "$" count == {{per_page}}

# @cell second
GET {{api}}/products
[Query]
page: {{second_page}}
per_page: {{per_page}}
HTTP 200
[Captures]
third_page: header "X-Next-Page" toInt

# @cell third
GET {{api}}/products
[Query]
page: {{third_page}}
per_page: {{per_page}}
HTTP 200
[Asserts]
header "X-Page" == "{{third_page}}"
