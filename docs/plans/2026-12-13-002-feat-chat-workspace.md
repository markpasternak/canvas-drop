# Canvas Drop workspace in chat

[Issue #205](https://github.com/markpasternak/canvas-drop/issues/205). Deliver these units in order, one reviewed PR each, then one production cutover.

1. Shared MCP navigation and client fallbacks. Retain old resources. Check text-only and limited clients, keyboard and phone.
2. Share, recipient checks and team access. Show effective access before removing a grant. Recheck roles and recipients, preserve team grants, preview anonymous access. Never send invitations in a production test.
3. Browse and replace media and select files. Use bounded samples, exact paths, direct links and draft staging. Revalidate selections before handing them back.
4. Desktop and phone previews, QR and readiness checks. Use the isolated renderer, restrict inputs to authorized releases, preserve capture opt-outs and check missing assets.
5. Point to a region and pass visual feedback to chat. Capture the viewport and normalized region against a specific version. Support keyboard use, correction and copy fallback.
6. Compare releases, recover files and roll back. Check both release identity and live pointer, confirm before changing publication. Preserve unrelated edits and live data.
7. Resume work and inspect aggregate usage. Use authorized recents, pins and draft state. Show activity and aggregate metrics without naming viewers.
8. Publish tables, dashboards, comparisons, scenarios and galleries. Keep the existing static trust boundary. Validate bounded schemas and selections, add examples, refresh launch pages and guides.

Run lint, type checking, chat bridge tests and the dashboard and both database suites for each unit. Inspect generated files. Review each diff and require green CI. Verify the final build and handoff, the backup and rollback path, service health, documentation and restricted access. Test native clients only through existing connections. A text response does not establish that controls appeared.
