# HTTP exchanges

A host whose cells send HTTP requests describes the exchange an output shows under `mori.http` in the output's [mimebundle](../../src/Bundle.ts) metadata. The [Hurl host](../../../@mori-hurl/README.md) does this for every response it shows. The [Effect module](../../src/extensions/http.ts) defines the schema.

```json
{
  "text/html": "<table>…</table>",
  "__metadata__": {
    "mori.http": {
      "method": "GET",
      "url": "http://127.0.0.1:41873/catalog",
      "status": 200,
      "content_type": "application/json",
      "bytes": 412,
      "started_at": "2026-12-06T09:14:02.381Z",
      "duration_ms": 3.4,
      "first_byte_ms": 3.1,
      "requests": 1,
      "cache": {
        "etag": "\"catalog-3\"",
        "last_modified": "Sun, 06 Dec 2026 09:00:00 GMT",
        "expires_at": "2026-12-06T09:14:32.381Z",
        "revalidated": false
      }
    }
  }
}
```

## Fields

| Field           | Meaning                                                                                                           |
| --------------- | ----------------------------------------------------------------------------------------------------------------- |
| `method`, `url` | The final request the cell sent, after any redirects.                                                             |
| `status`        | The response's status code.                                                                                       |
| `content_type`  | The response's media type without parameters, or null.                                                            |
| `bytes`         | The size of the response body.                                                                                    |
| `started_at`    | When the request started.                                                                                         |
| `duration_ms`   | How long the exchange took, and `first_byte_ms` how long until the first byte arrived.                            |
| `requests`      | How many requests the cell sent, redirects and earlier entries included.                                          |
| `cache`         | The response's validators and lifetime, from its `ETag`, `Last-Modified`, `Cache-Control`, and `Expires` headers. |

`cache.expires_at` is when the response stops being fresh by [RFC 9111](https://www.rfc-editor.org/rfc/rfc9111#name-freshness): `Cache-Control: max-age` counted from the response's arrival, or else `Expires`. A notebook's runtime is a private cache, so `s-maxage`, which binds shared caches only, does not count. A response marked `no-cache` or `no-store`, or with a zero lifetime, is stale when it arrives. Without any of these, `expires_at` is null and the response says nothing about its lifetime. `cache.revalidated` is true for a `304 Not Modified` answer to a conditional request, which confirms that the copy the cell's validator names is still the server's.

## Freshness and expiry

The core decides whether a result is current: its code and inputs are the ones it ran with. `mori.http` answers a different question, whether the server's copy may have changed since the response arrived. A client shows an output whose `expires_at` has passed as expired, beside its core freshness, and never treats it as outdated. Run stale, the auditor, and links keep following the core's rules, so an expired response reruns only when someone runs its cell, which sends the request again and revalidates it with whatever conditional headers the cell writes.

## Lifetime

The exchange is part of the output record and lives exactly as long as that output. A client replaces the output whole, so it never pairs an exchange with another output. `Http.detach` splits an output into what it shows and the exchange it describes, and `Http.expired` tells whether the lifetime has passed at a given time.

## Why an extension

`mori.http` adds no records and no operations. It rides in an output's metadata for mori's own clients: the web app's output header and the agent toolkit's reads. A stock marimo client draws the output's representations unchanged and skips the metadata.
