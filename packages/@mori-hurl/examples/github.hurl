# @cell intro
# # marimo on GitHub
#
# This document reads [marimo-team/marimo](https://github.com/marimo-team/marimo)
# through [GitHub's REST API](https://docs.github.com/en/rest): the repository,
# its latest releases a page at a time, and the people who contribute most.
#
# GitHub answers 60 requests an hour to each address without a token, and each
# cell below spends one when it runs. The demo passes GitHub's address as
# `github` and an `Authorization` value as the secret `github_auth`: `Bearer`
# and the token in `GITHUB_TOKEN` when the demo's environment has one, which
# raises the limit to 5,000 an hour, and nothing otherwise, which GitHub reads
# as anonymous. Any fine-grained personal access token reads public
# repositories, so one created with no repository access and no permissions is
# enough.

# @cell repo
GET {{github}}/repos/marimo-team/marimo
Accept: application/vnd.github+json
X-GitHub-Api-Version: 2022-11-28
Authorization: {{github_auth}}
HTTP 200
[Captures]
repo_etag: header "ETag"
stars: jsonpath "$.stargazers_count"
forks: jsonpath "$.forks_count"
open_issues: jsonpath "$.open_issues_count"
license: jsonpath "$.license.spdx_id"

# @cell check-note
# ## Asking whether it changed
#
# GitHub sends `Cache-Control: max-age=60`, so the copy **repo** holds is
# GitHub's for a minute, and mori shows when that minute runs out. **check**
# sends the `ETag` **repo** captured as `If-None-Match`: GitHub answers
# `304 Not Modified` without the body while the repository is unchanged, and
# `200` with the new copy once it changed. A `304` is free of the hourly limit
# only for a request with a token. Without one it counts like any other.

# @cell check
GET {{github}}/repos/marimo-team/marimo
Accept: application/vnd.github+json
X-GitHub-Api-Version: 2022-11-28
Authorization: {{github_auth}}
If-None-Match: {{repo_etag}}
HTTP *
[Captures]
answer: status
[Asserts]
status toString matches /^(200|304)$/

# @cell releases-note
# ## Releases, a page at a time
#
# GitHub sends a list in pages of `per_page` items and names the next page in
# the `Link` header. **releases** captures that URL, so **older** fetches the
# page after it. Change `per_page` and both pages fetch again.

# @cell releases
GET {{github}}/repos/marimo-team/marimo/releases
Accept: application/vnd.github+json
X-GitHub-Api-Version: 2022-11-28
Authorization: {{github_auth}}
[Query]
per_page: {{per_page}}
[Options]
variable: per_page=8
HTTP 200
[Captures]
latest: jsonpath "$[0].tag_name"
older_page: header "Link" regex "<([^>]+)>; rel=\"next\""
[Asserts]
jsonpath "$" count == {{per_page}}

# @cell older
GET {{older_page}}
Accept: application/vnd.github+json
X-GitHub-Api-Version: 2022-11-28
Authorization: {{github_auth}}
HTTP 200
[Captures]
oldest_shown: jsonpath "$[*].tag_name" last

# @cell contributors
GET {{github}}/repos/marimo-team/marimo/contributors
Accept: application/vnd.github+json
X-GitHub-Api-Version: 2022-11-28
Authorization: {{github_auth}}
[Query]
per_page: 25
HTTP 200
[Captures]
contributors: jsonpath "$"
