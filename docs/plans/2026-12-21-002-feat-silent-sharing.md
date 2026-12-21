# Silent sharing for individual canvas grants

Track [#227](https://github.com/markpasternak/canvas-drop/issues/227) in one release unit.

## U1. Choose whether to send email with each change

- Offer a checked “Skicka e-postavisering” checkbox when adding a person or changing their role in the dashboard and chat Share view. Reset the choice for the next action.
- Accept optional boolean `notify` on HTTP allowlist additions, invitations and role updates and on the corresponding MCP tools. Omission and true preserve the configured behavior.
- For false, keep all access checks, grants, pending sign-in, audit and realtime behavior. Skip both recipient and owner mail before message creation. Return `emailDelivery: {status: "skipped", reason: "silent"}` and record the choice on the access audit event.
- Keep verified sign-in free of notification work. Leave global settings, account admission and team membership alone.
- Verify with isolated test accounts, a mail double with email enabled, normal sends, no-op grants, pending activation, role changes, rejection paths, HTTP/MCP parity and UI tests. Refresh generated documentation and chat resources, run both database suites, review and check CI.
