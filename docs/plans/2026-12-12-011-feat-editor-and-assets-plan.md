# Editor, assets and administration

[Tracking issue #189](https://github.com/markpasternak/canvas-drop/issues/189)

Ship the six approved units in order. Review each change independently and deploy the six merges together.

1. Stabilize the administration shell at every width. Replace shifting tabs with a dedicated rail and phone menu. Keep the list visible while inspecting a connection or event. Allow navigation between activity, profiles and canvas inspection. Retain the guards around editing credentials and the distinction between request failures and disabled profiles.
2. Give the editor the full viewport. Keep one file selector and clear Code, Split and Site modes. Restore the authorized file, position and workspace, add quick open and project search. Keep the safety checks on saves, navigation and permissions.
3. Preview the selected file. Render Markdown safely, paginate PDF, show bounded data tables, JSON trees, fonts and ZIP directories. Keep source and download. Give standalone media room for playback, timing, waveform and poster selection.
4. Add gallery navigation and image inspection, dimensions, zoom, transparency backgrounds, live comparison, GIF controls and isolated SVG preview with source. Find static references and inspect a page that uses the asset.
5. Keep a last-tested result through autosave without silently executing a new script revision. Compare draft with live, surface per-file changes, allow line navigation and safe recovery. Check stale review and concurrent publish cases.
6. Finish direct file hosting, copyable links and embed snippets. Add explicit image resize, crop, rotate, compression and format choices with recoverable originals. Cover actions with the existing service and MCP permissions. Refresh guides, screenshots and tour. Rehearse release and rollback.

## Verification

Use focused regression tests and realistic browser checks at phone and desktop sizes. Include keyboard, skins, access and empty, error, large-file and stale states. Never upload user files to a preview service. Keep unknown data inert, limit preview work and fall back to download. Run lint, typecheck, the complete SQLite, Postgres and dashboard suite and independent review per PR. Merge through protected CI. Verify the pinned production revision, a backup and rollback route before deployment, then check health, access, the dashboard and preview worker.
