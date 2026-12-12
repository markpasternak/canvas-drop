# Resumable large files

Tracking [#183](https://github.com/markpasternak/canvas-drop/issues/183) · U1

Use the existing expiring upload sessions, draft revisions and conditional publication. Hash files incrementally. Send large files in 8 MiB parts. Keep the existing small-file batches, raw file and ZIP limits. Operators can raise the per-file allowance for verified uploads up to the total canvas cap without raising request limits.

1. Scope staged parts to actor, canvas, destination, length and digest. Validate every part and verify the whole file before atomic promotion on local and S3 storage. Reclaim expired parts.
2. Share the protocol across the dashboard, authenticated deployment API and MCP. Preserve editor grants, replacement preconditions and publication tokens.
3. Expose byte progress, pause and recovery in Create and the editor. Reuse acknowledged parts when the same files are selected again. Leave drafts unpublished until explicit publication.
4. Test interruptions, retries, mismatches, expiry, concurrency and access. Run both database suites, dashboard and browser tests, build, review, and require green CI before merging.
5. Roll out with a backup. Verify a private recording larger than the previous per-file cap, range reads and screenshot behavior. Remove test data and the worktree.

No schema changes. Old clients retain their original bounds. A rollback must retain the stored files and serve published versions.
