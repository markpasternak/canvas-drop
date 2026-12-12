# A static recording example on the welcome page

[Plan](../plans/2026-12-12-009-fix-static-recording-hero-plan.md) · [#185](https://github.com/markpasternak/canvas-drop/issues/185)

Keep the signed-out example under the same test as the rest of the page.
The old seat simulation required several actions to explain a change at a
stable address. The welcome page now shows a still from the same Sundown
recording as the tour. The caption links to the recording instructions.
The downloadable planner, its import path in Create and the product tour are
independent features.

To regenerate the still from the repository fixture, run this from the root.

```sh
ffmpeg -loglevel error -ss 3 -i scripts/fixtures/Sundown.mp4 -frames:v 1 -f image2pipe -vcodec png - | cwebp -quiet -q 91 -o docs/site/assets/landing-sundown.webp -- -
```

Rebuild `pnpm landing:carousel` after changing the tour's client script.
On the no-script path the tour remains a native horizontal scroller. A
positioned viewport keeps its absolutely positioned, visually hidden labels
inside the scroller. Without that containing block the full document can
grow to the width of all twelve screenshots. Include the no-script path in
width checks and activate the guide link with the keyboard.
