/** Which URLs a host's `allow` list lets through. */
import { expect, it } from "vite-plus/test";
import * as Policy from "../src/internal/policy.ts";

const allow = Policy.prefixes(["https://api.example.com/v1", "http://127.0.0.1:8080/"]);
const permitted = (url: string) =>
  typeof allow !== "string" && Policy.permits(allow, url);

it("lets a request reach only what lies under a listed URL", () => {
  for (const url of [
    "https://api.example.com/v1",
    "https://API.example.com:443/v1/users?q=../x#..",
    "https://api.example.com/v1/projects/group%2Fname",
    "https://api.example.com/v1/a..b/...",
    "https://api.example.com/v0/../v1/users",
    "http://127.0.0.1:8080/any",
  ]) {
    expect([url, permitted(url)]).toEqual([url, true]);
  }
  for (const url of [
    "http://api.example.com/v1",
    "https://api.example.com/v10",
    "https://api.example.com/v1/../admin",
    "https://api.example.com/v1/%2e%2e/admin",
    "https://api.example.com/v1/..%2fadmin",
    "https://api.example.com/v1/x%2F%2E%2E%2f..%2Fadmin",
    "https://api.example.com/v1/..%5cadmin",
    "https://api.example.com.evil.test/v1",
    "https://api.example.com@evil.test/v1",
    String.raw`https://evil.test\@api.example.com/v1`,
    "http://127.1:8080/any",
    "http://127.0.0.1/any",
  ]) {
    expect([url, permitted(url)]).toEqual([url, false]);
  }
});
