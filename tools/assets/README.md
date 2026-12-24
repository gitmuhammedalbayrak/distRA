# Tools that make the 3D assets

`distra/web/assets` is part of the repository. You need these scripts only to change a model, a texture or an
animation. Nothing here ships with distRA, and distRA itself needs none of it to run.

## What you need

- Node 20 or newer, and `npm install` in this directory
- for models and pictures that are rendered: a Python with Blender 4.5 as a module (`pip install bpy==4.5.4`, Python 3.11);
  below it is called `<blender python>`
- for the backs of the books: NumPy and Pillow for the usual Python (`pip install numpy pillow`) and the fonts Caladea,
  Carlito, Inter and Liberation Serif
- for the people: a checkout of [Microsoft Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox) (about 10 GB)
- for the pictures of people and places: Chromium for Playwright (`npx playwright install chromium`)

`<cache>` is any empty directory outside the repository. Downloads and intermediate files stay there.

## What makes what

| Assets | Commands |
| --- | --- |
| `materials`, `sky` | `node materials/build.mjs <cache> ../../distra/web/assets` |
| `buildings` | `node buildings/build.mjs <cache> ../../distra/web/assets/buildings` |
| `furniture` | `fetch.py`, `library.py`, `build.py` and `pack.mjs`, see the head of `furniture/build.py` |
| `humans` | `node humans/build.mjs <rocketbox checkout> ../../distra/web/assets/humans` |
| `nature` | `fetch.mjs`, `textures.mjs`, `leafcards.py`, `atlas.mjs`, `trees.mjs`, `props.py`, `props.mjs`, `horizon.mjs` |
| `journey` | `node journey/build.mjs <cache> <blender python> ../../distra/web/assets/journey` |
| `places` | `node places/photograph.mjs ../../distra/web/assets/places` |
| `distra/web/js/vendor/three` | `node vendor_three.mjs node_modules/three/examples/jsm ../../distra/web/js/vendor/three` |

Every script says at its top how it is started and what it reads. Furniture sizes come from
`distra/furniture_catalog.py`: after a change there, build that model again.

## Rules

- Only sources that are CC0, in the public domain or MIT. Name each one in the `CREDITS.md` of its directory.
- The page loads everything from its own server, so no script may write an address into an asset.
- Look at the result in the browser, at the lowest quality too: `http://127.0.0.1:8484/?mode=3d`, then settings (O).
