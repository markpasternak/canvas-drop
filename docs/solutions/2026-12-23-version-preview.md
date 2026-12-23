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
Choose the file from the version's list when the frame cannot load.

## One view for the site and its files

A version opens like the editor: its file list beside the site or the chosen
file. Four details are easy to lose in a refactor.

- Choosing a file replaces the history entry, so Back returns to the list. Links
  followed inside a frame add entries of their own, and each one costs an extra
  Back. Close uses Back only if no site frame was shown. `history.length` stops
  at 50 and cannot tell.
- The dialog's Tab trap sees neither a frame's links nor a player's controls.
  Keep a link after both. It finds the source editor by `contenteditable`.
- Dialogs opened from the view render inside its panel. The modal stack then gives
  Escape and Tab to the top one. A dialog opened from a menu needs `restoreFocus`,
  because the menu item that had focus is gone when the dialog closes.
- The media route serves audio, video and raster images. SVG stays out: it can
  carry scripts, and its source is readable as text.
