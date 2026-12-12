# Replace the seat simulation with a recording example

[Issue #185](https://github.com/markpasternak/canvas-drop/issues/185) · U1

Use the signed-out lead area to answer a concrete question. What happens to a shared recording link after the next cut is published?

- Replace the seat counts, fake publish controls and client state with a static still from the existing Sundown recording, a short caption and a direct link to the recording guide.
- Keep sign-in, self-hosting, MCP, the product screenshot tour and the separately downloadable workshop project. Remove unused CSS and JavaScript. Rebuild the shipped bundle.
- Check responsive geometry, keyboard access, no-script behavior, all skins and dark mode. Run review, tests and CI before merge. Verify the deployed welcome page and homepage.
