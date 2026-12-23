---
title: SameSite cookies let a sibling canvas load the dashboard API as a script
type: architecture
area: auth
date: 2026-12-23
---

In subdomain mode a canvas is same-site with the dashboard. A `<script src>` on one
canvas could load a private `.js` file from `/api/canvases/:id/preview/`, the draft file
API or a retained version, with the visitor's login cookie. The script then ran in, and
could be read by, the other canvas. This broke §12.0 #4. A role check does not help,
because the request really comes from the editor's browser.

## Why the simple fixes fail

| Fix | Problem |
| --- | --- |
| Refuse `Sec-Fetch-Site: same-site` | A redirect through an outside host makes the request `cross-site`. Chrome still sends the Lax cookie. |
| Also refuse `cross-site` | A sandboxed preview has an opaque origin, so its own files are `cross-site`. WebKit sends the login cookie for them. |
| `Cross-Origin-Resource-Policy: same-origin` | Expected to block the opaque preview frame too. |

`apiEmbedGuard` refuses both, except for a top-level page load and a preview URL that
carries the account's own key. The key is an HMAC over the session (the account in other
modes) and one draft or version. It is not a credential. Every request still passes the
gateway and role check.

A script in the previewed page can read its own address, including the key. Draft keys
expire within two days, so an editor who is later removed cannot keep using one through
another editor's browser. A version key lasts as long as the session, and its files never
change.

The guard skips canvas hosts, where a published file may live under `/api/`.

A draft frame gets its key by redirect when `Sec-Fetch-Dest` is `document` or `iframe`.
A shared or expired address moves to the visitor's own key.
Never redirect another destination and never return the key in a header or an error. The
dashboard's links stay the same. Relative files inherit the keyed address.

## Checks

- Test new `/api` reads with `same-site` and `cross-site`, with a valid cookie.
- Test sandboxed previews in WebKit as well as Chrome. They differ in which cookies they send.
- Preview files have their own rate limit. One page can load more files in a minute than
  the dashboard's whole budget.
- `history.length` stops at 50. Never compare it to detect navigation inside a frame.
