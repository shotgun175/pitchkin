# Pitchkin icon

The Pitchkin app icon is a bold P whose round bowl has a round hole. The upper-left quarter of the bowl is cut into three marigold pie slices pointing at the hole, pulled slightly apart, on a deep blue square with a long flat shadow running toward the bottom right.

These files, and the pictures made from them in `apps/web/static/icons/`, are not under the repository's MIT license: see [LICENSE](LICENSE) in this folder.

## Files

- `pitchkin-icon.svg`: the master app icon. Deep blue gradient background (#145386 to #0B3B6C), shadow #0B3868, off-white P #F7F6F6, marigold slices #FCAF1E.
- `pitchkin-icon-cobalt.svg`: the same shapes in the app's cobalt (#2443D6), kept for reference only.
- `pitchkin-mark.svg`: the P and the slices alone on a transparent background, in the app's colors, for dark surfaces inside the app.
- `pitchkin-mark-light.svg`: the same shapes for light surfaces, where a white P cannot be seen. The P is #145386 and its edge #0B3B6C, the two blues of the icon's background.

## Which one to use

- On a Home Screen, in a browser tab or in a list of apps: the icon.
- Inside the app, on its own background or a card: the mark. `Mark.svelte` draws the one that goes with the theme. It takes the shapes from `pitchkin-mark.svg` and the colors from `tokens.ts`; a test holds those to the two files.

## Geometry

- `viewBox="0 0 1024 1024"` with no width or height. The background is a full-bleed square with no rounded corners, so iOS and Android apply their own masks.
- The P and the slices stay within 316 px of the center, inside the maskable safe zone (radius 409.6). The shadow runs off the canvas on purpose.
- Only `M`, `L`, `A` and `Z` path commands: true circular arcs and straight lines, with no curves, filters, masks or raster images.
- Every subpath winds the same way, so overlapping shapes join cleanly.

## Changing the icon

The shapes change only with the owner's approval. After a change of `pitchkin-icon.svg` run `npm run icons`, which makes the app icons in every size and the favicon in `apps/web/static/icons/`, and commit them. The two marks have the same shapes, so change both.
