---
title: Preview a site or recording from an immutable version
type: architecture
area: storage
date: 2026-12-23
---

A version number can be reused after deletion. Carry both the number and
the immutable ID through inspection, the dashboard link and every media
request. The browser player cannot attach a custom precondition header.
Resolve the path in that exact manifest after checking the management role
again. A new publish must never redirect an old seek to the newer film.

An intact manifest can refer to a missing object. Check its size when
opening or rechecking the preview. Keep that extra check off the seek path
and stream the requested range with `assetResponse`.

A modal focus trap sees the video element while focus moves inside native
playback controls. If the video is last in the tab order, trapping Tab
there skips the remaining controls. Keep the new-tab link after the player
and test keyboard navigation with a real browser.

## Keep navigation inside the selected version

A page's resource policy restricts embedded media. A link can still
navigate the frame. Use a dashboard-owned wrapper with a frame-src policy
for the exact version and script mode. Keep the opaque sandbox on both
the inner frame and the response. Pin relative links and assets to one
manifest. Keep the draft editing bridge out of historical responses.

## Test with a real session

Dev auth can hide a missing cookie. A sandboxed page has an opaque origin
and its requests for styles, links and recordings can lose the Lax login
cookie. The browser journey seeds a database session and uses OIDC mode.
Check the returned CSS and the decoded video, since an HTML sign-in card
could also return 200.

An authorised same-origin dashboard inspection sets a 15-minute Secure,
HttpOnly, SameSite=None cookie for OIDC site previews. The server accepts it
only for GET and HEAD under the matching session-specific version prefix.
Check the live session row and current management role on each request.
Never refresh the login through this cookie. Account changes clear it.
The dashboard rechecks an open site every ten minutes. Revocation blocks
new requests but cannot recall files or ranges a browser already received.

This depends on same-origin Fetch Metadata and browser cookie support.
An upstream proxy must authenticate sandboxed requests independently.
Use Inspect and its standalone player when the frame cannot load.
