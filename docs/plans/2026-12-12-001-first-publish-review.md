# First publish, from local setup to a working link

12 December 2026 · Local evaluation on 6be502e. Proposed changes for review.

The product review asks how to improve Canvas Drop across the whole journey.
This local example addresses reproducible first-use defects in one unit. The
larger idea list is for prioritization. There is no release or deployment here.

## U1 · First use

- Start an empty local development instance with a small set of working samples.
  Keep the existing volume and screenshot fixtures available explicitly. Verify
  opt-out and repeat launch, and leave existing content and capture policy alone.
- Check the browser SDK on a headless start, and make the welcome page's legal
  and font routes work through Vite. Verify the served MIME types and pages.
- Respect the management API's Retry-After response during a multi-file draft.
  Resume the same file with its existing precondition. Bound consecutive retries,
  allow the user to pause, handle navigation, keep uncertain writes recoverable,
  and never deploy or change the audience as a side effect of upload.
- Make draft progress, file counts and the live link versus management actions
  unambiguous. Check the narrow Connections page and distinct admin page titles.
- Align the first-run, sharing and URL guidance with behavior. Rebuild docs.
- Test browser journeys on a fresh isolated database and run lint, typecheck,
  both in-process database dialects, dashboard tests and the build.

No new HTTP/MCP surface, authorization, schema, rate limits, production defaults
or storage semantics. Preserve the existing deploy-is-live contract.
