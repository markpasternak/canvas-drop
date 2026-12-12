# Finish automatic previews inside the capture deadline

Issue #154. The service must keep automatic screenshots available while addressing
two timeout classes. One unit covers navigation, layout, capture and verification.

- Reproduce a streamed video at the root, a complete page with outstanding media
  or requests and a large fixed-width document. Measure timing with local fixtures.
- Base readiness on the document and a decoded video frame. Treat network quiet
  as a bounded hint. Keep a single overall time budget including layout fallback
  and preserve the wider framing of fixed-width pages.
- Preserve the authenticated, version-pinned request path and existing network
  controls. Keep the old image on error. Never replace custom or disabled covers.
- Bound browser startup and context cleanup. Pin each request and the final
  write to the published version. Serialize writes to shared cover files with
  mode changes and with the gated link preview read.
- Verify with real Chromium, timing and failure regressions, the normal build and
  CI matrix, and independent review. Retry only affected current automatic
  previews after the release. Test a private standalone recording end to end.
