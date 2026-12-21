---
title: Skip both email paths for one canvas grant
type: architecture
area: sharing
date: 2026-12-21
---

[Plan](../plans/2026-12-21-002-feat-silent-sharing.md) · [Issue #227](https://github.com/markpasternak/canvas-drop/issues/227)

A canvas grant can create two independent messages. The invite service handles the recipient and the people service asks for an owner notice when another editor grants editor access. Pending addresses normally bypass the existing-user event toggles. Keep the explicit opt-out ahead of template lookup on both paths. Exercise them with an editor acting on someone else's canvas, an enabled mailer double and a spy on template reads. A control grant should still reach the intended recipients.

Keep the choice on the request and its audit event. The pending row carries the role. Verified sign-in only claims the grant and has no notification job to run. Check the exact-address match and rerun materialization to catch accidental deferred mail.

The dashboard accepts another address while an add request is running. Associate the email and checkbox with that submission so a late response cannot overwrite the next choice. For a cached chat view, publish a new workspace resource URI and retain the prior URI for hosts with an older tool catalog. Deploy the server and dashboard together because an older server can ignore an unknown request field.
