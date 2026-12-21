# Sharing by email and personal suggestions

Track [#229](https://github.com/markpasternak/canvas-drop/issues/229) in one release unit.

## U1. Make suggestions optional when sharing

- Keep the email readable. Only show a list below the input when there are real suggestions. Explain that a full email works without a match and first-time users must sign in with that verified address. Preserve explicit submission, roles and per-grant notification choices.
- On a personal canvas in an installation with organizations, suggest only signed-in people already listed directly on another live, unexpired personal canvas the caller owns. Use the caller's own scope even when editing another person's canvas. Keep organization, team and single-workspace scopes intact. Use the existing HTTP and MCP search service.
- Preserve admission policy. Never use an empty suggestion list to decide whether someone has an account or whether access is permitted.
- Verify with isolated accounts, both database dialects, keyboard and pointer interaction, a narrow screen, and a pending grant. Update the sharing guide and tool description.
