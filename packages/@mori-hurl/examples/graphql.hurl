# @cell intro
# # Reviews over GraphQL
#
# A GraphQL query only reads, so **coffees** reruns like any GET. A mutation
# writes, so **review** runs only when you run it. `first` and `category` are
# parameters: change one and the query runs again.

# @cell coffees
POST {{api}}/graphql
[Options]
variable: category="single origin"
variable: first=5
```graphql
query Coffees($category: String, $first: Int) {
  products(category: $category, first: $first) {
    id
    name
    origin
    price
    stock
  }
}

variables {
  "category": "{{category}}",
  "first": {{first}}
}
```
HTTP 200
[Captures]
coffees: jsonpath "$.data.products"
favourite: jsonpath "$.data.products[0].id"
[Asserts]
jsonpath "$.errors" not exists

# @cell review
POST {{api}}/graphql
```graphql
mutation Review($product: Int!) {
  addReview(productId: $product, rating: 5, text: "Bright and sweet, like stone fruit.") {
    id
    rating
  }
}

variables {
  "product": {{favourite}}
}
```
HTTP 200
[Captures]
review_id: jsonpath "$.data.addReview.id"

# @cell reviews
POST {{api}}/graphql
```graphql
query Reviews($id: Int!) {
  product(id: $id) {
    name
    reviews {
      id
      rating
      text
    }
  }
}

variables {
  "id": {{favourite}}
}
```
HTTP 200
[Captures]
reviews: jsonpath "$.data.product.reviews"
