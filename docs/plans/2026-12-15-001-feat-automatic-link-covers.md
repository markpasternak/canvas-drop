# Automatic covers for shared links

Track [#221](https://github.com/markpasternak/canvas-drop/issues/221) in one release unit.

## U1. Separate cover selection from link disclosure

- Keep the existing screenshot worker, custom cover pinning, published URLs, public-page metadata and signed-in gates. Use universal Open Graph and Twitter cards. No workspace app or preview fetch should trigger a capture.
- Offer an explicit automatic policy for whole-organization links. Prefer a custom cover. Otherwise use only the completed, current publication's OG screenshot when capture is enabled. Fall back to the brand image. Keep the existing off, title and custom-only meanings, including legacy true, false and inherit values. New installations stay off.
- Apply one policy to the crawler, signed-out image fetch and managed preview. Recheck access, status, expiry, version, mode and policy at image delivery. Prevent previously shared image URLs from serving a later capture. Keep automatic images private on restricted and password-protected links.
- Make the effective policy and disclosure visible near sharing and in Settings. Support explicit opt-out, title, custom-only, automatic and return to default for owners and editors. Carry choices through audited HTTP and MCP updates, with the same permissions. Document the admin settings, publishing behavior and third-party caches.
- Verify old defaults, explicit privacy choices, changed versions, missing captures, failed jobs, settings changes, access changes, and authenticated previews on both database engines. Check responsive UI, generated docs, lint, typecheck, builds, review and CI before merge.
- Ship without silently migrating existing visibility. Verify anonymous crawler cards, image bytes, normal access gates, screenshot generation, cleanup and rollback readiness.
