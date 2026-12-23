# Pitchkin icon

The Pitchkin app icon is a bold P whose round bowl has a round hole. The upper-left quarter of the bowl is cut into three marigold pie slices pointing at the hole, pulled slightly apart, on a deep blue square with a long flat shadow running toward the bottom right.

These files are not under the repository's MIT license: see [LICENSE](LICENSE) in this folder.

## Files

- `pitchkin-icon.svg`: the master app icon. Deep blue gradient background (#145386 to #0B3B6C), shadow #0B3868, off-white P #F7F6F6, marigold slices #FCAF1E.
- `pitchkin-icon-cobalt.svg`: the same shapes in the app's cobalt (#2443D6), kept for reference only.
- `pitchkin-mark.svg`: the P and the slices alone on a transparent background, in the app's colors, for dark surfaces inside the app.

## Geometry

- `viewBox="0 0 1024 1024"` with no width or height. The background is a full-bleed square with no rounded corners, so iOS and Android apply their own masks.
- The P and the slices stay within 316 px of the center, inside the maskable safe zone (radius 409.6). The shadow runs off the canvas on purpose.
- Only `M`, `L`, `A` and `Z` path commands: true circular arcs and straight lines, with no curves, filters, masks or raster images.
- Every subpath winds the same way, so overlapping shapes join cleanly.

## Changing the icon

The shapes change only with the owner's approval and must keep matching the chosen sketch in the owner's design log. App icon sizes, the favicon and splash screens are made from `pitchkin-icon.svg`.
