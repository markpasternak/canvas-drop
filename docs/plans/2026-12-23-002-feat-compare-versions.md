# Compare versions and the saved draft

Tracking [#239](https://github.com/markpasternak/canvas-drop/issues/239). Each unit ships independently through a reviewed PR. U1 provides the comparison workspace for the other three units. Keep all reads scoped to the canvas, current management grant and exact selection. Leave publication, access, runtime files and KV alone. Never initialise a draft from history. Expose the same comparison and signed-in review link to MCP.

## U1. Review changes

Select two ready snapshots or one and a saved draft, swap, filter and step through files. Keep the selection in the URL. Pair only unique moves with identical hashes. Provide read-only split and inline syntax-highlighted source, intraline differences, folding, whitespace controls, keyboard movement, plain text, file sizes and hashes. Use existing guarded file restore. Link from publish review.

Test number reuse, no draft, draft conflicts, reversed additions, ambiguous moves, same content, long text, permission denial and read-only handoff. Keep role and tool inventory tests current.

## U2. Compare pages and artwork

Match page paths inside the existing sandbox at phone and laptop sizes. Provide split, swipe and opacity controls. Link static references to changed files. For images add linked zoom and pixel differences. Test isolation, missing references, mixed dimensions, keyboard control and mobile sizing.

## U3. Compare documents and data

Add a table matched by unique key, JSON changes by path, Markdown reading, isolated SVG, synchronised PDF pages, zoom, changed-page thumbnails, overlays and text, paired font samples and ZIP directory changes. Show source or metadata on malformed or unsupported inputs. Test limits, duplicate keys, reorder, partial output and hostile markup.

## U4. Compare recordings

Provide linked video and audio transport, A/B listening, frame stepping, split and swipe video, and bounded audio waveforms. Test seeking, offset and duration differences, failed playback, cleanup and version-pinned ranges. No automatic playback.

No automatic regression report, hunk restore or Office parsers in these units.
