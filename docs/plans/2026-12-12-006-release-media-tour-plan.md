# Release the media tour and updated app runtime

Tracking issue #180. U1 prepares one release after the design and media changes.

- Capture the real video preview with a local synthetic recording. Include the
  same screen in the landing walkthrough and README animation. Verify frame
  integrity, the full screenshot inventory and the narrow layout.
- Refresh the Node 26 patch, Vite and Playwright in the workspace, release
  images and documentation. Add an explicit server option for requiring the
  Chromium sandbox on compatible hosts. Preserve existing operator choices.
- Gate on unit and browser coverage, fresh and upgraded storage, independent
  review, full local checks and the CI matrix. Stage a locked build and verify
  the browser in isolation. Back up, rehearse the upgrade and keep rollback
  available before switching traffic. Verify health, asset hashes, the tour
  and access boundaries before retiring merged branches.
