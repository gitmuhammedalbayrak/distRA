# The 3D world

The page opens in 3D: the city around you, its buildings, rooms, desks and papers, the people and AI staff who are in it
right now. Everything on screen comes from `/api/gui/state` (what exists) and from one live stream (who is where and what they say).
It runs offline with the bundled `three.min.js`; there is no build step for the code.

## Using it

| Key | Does |
|---|---|
| `W A S D`, or a click on the floor | walk; `Shift` runs, `Space` jumps or stands up |
| arrows | walk and turn the view, so that nobody needs a mouse; while a mouse turns it they walk sideways |
| `E` or a click | use what the hint names: sit down, open a desk, a cabinet or a board, talk to somebody |
| `Enter` | write; `/f name text` whispers, `/b text` shouts through the building, `/` lists all commands; `Y` answers the last whisper |
| `N` | microphone on and off; held down it is on until the key is let go |
| `Z` | gestures |
| `F` | places and search: people, rooms, desks, documents and books; `Enter` brings you there and opens them. The bus stop leads to other cities |
| `V`, `U`, `Tab` | first or third person, view from above, map |
| `P`, `G` | list of the people in the city, call the assistant |
| `X`, `B` | move, turn (`R`), repeat (`C`) and remove (`Delete`) furniture, resize the building; catalogue of furniture and buildings. Without a mouse `E` chooses what is in the middle of the view and the arrows move it |
| `H`, `C` | fish at the river, look into the bag |
| `O` | settings: picture, sound, camera |
| `M` | 2D desktop |

The letter that a key types counts, so everything is where a Turkish Q or F keyboard has it; keyboards without Latin letters go by the position (`keyOf` in `input.js`).

`?mode=2d` or `?mode=3d` picks the first view for one visit; otherwise the page remembers the last one. On a phone the left side of the picture is a stick to walk with.

## Picture quality

The tier follows the graphics driver and the frame rate; people can choose it in the settings and `?quality=low|medium|high` forces it.

Within a tier `quality.js` adapts the resolution every two seconds. The picture is finer than the pixels of the page only while that leaves at least 48 frames a second, and coarser only below 27. A step that brings no speed is
taken back, because then the processor or the screen sets the pace. Only when that is not enough and the frame rate stays under 20, the next lower tier is taken; the browser remembers it for a day.
The view that is open then only gets less to do for a picture (`CHANGEABLE` in `quality.js`). Its light and materials stay until it is opened again, so that a room which is drawn later looks like its neighbours.

| Tier | For | Draws |
|---|---|---|
| `low` | no graphics card (the bootable image, the browser tests) | plain lighting, no shadows, light models, half resolution if needed |
| `medium` | integrated graphics, phones | physically based materials, one shadow map, room light, grass near the eye |
| `high` | graphics cards | also a glow around bright light, sharper shadows, more lamps, grass and trees |

While the city loads nothing is drawn behind the loading screen. The shader programs are made beside the page in that time, so that walking starts without a stutter; the first picture brings the textures to the graphics card.

## How it is put together

`web/js/world3d.js` loads three.js and `web/js/world3d/main.js` when the view is opened for the first time. `main.js` creates the parts in a fixed order, runs the frame loop and takes everything apart again; `render.js` gives the graphics card back last, because a page may have a few drawing contexts only. Every part is a
`createX(world)` that returns an object with `dispose()` and, if it moves, `update(dt, now)`. The shared `world` object (`world.js`) holds the state, the message bus, server access, the keyboard and the HUD.

| Area | Modules |
|---|---|
| Frame | `main`, `world`, `hud`, `glyphs`, `input`, `names` |
| Plan of the city (pure, tested in Node) | `layout` (where walls, doors, stairs, streets are), `city`, `physics` (collisions, ways), `body` (one walking body), `interp` (replay of others' movements), `placement` (where furniture may stand) |
| Picture | `render`, `quality`, `materials`, `assets`; `town` puts up `nature`, `buildings` and `items` (each with a folder of its own) and does so again when somebody builds; `furniture-models`, `boards` |
| People | `player` (me and the cameras), `people3d` (everybody else), `worldsync` (live connection), `humans` (bodies, clothes, movements), `labels` (names and bubbles) |
| Talking | `chat3d`, `voice3d`, `social3d` (who is here, gestures), `companion3d` (the assistant), `crew3d` (AI staff) |
| Working | `interact` (what `E` and a click do), `desk3d`, `archive3d`, `documents3d`, `newdoc3d`, `library3d`, `reading`, `windows3d` (windows of the 2D page above the picture) |
| Building and furnishing | `edit`, `edit-undo`, `edit-marks`, `edit-resize`, `edit-house`, `found3d`, `catalog3d`, `bare` |
| Getting around | `minimap`, `places`, `search3d`, `guide` (brings me to what I chose), `journey3d` with `journey/`, `topview`, `fishing3d`, `xr` |

Rules that everything relies on:

- Metres; y is up; floor of a room at `room.y`; a model looks along +z and `yaw` turns it counter-clockwise seen from above. Angles are radians in the client, `rot_y` in server data is in degrees.
- **The same world data gives the same city in every browser.** Where buildings stand comes from the server; walls, windows, chairs around a table, trees and seat ids are computed from the data without chance. Live positions
  inside a room are relative to its centre.
- **Nobody is shown at an invented place.** A person without a live position stays where they were seen last, or is not drawn yet (the list of people and the chat name them already, `people.coming()`); only AI staff and people whom the server marks as `placeless` get a place from the routine
  (`mergePeople` in `people3d.js`, see `LIVE_POSE.md`).
- **What stands on a table belongs to it.** Its place is stored in the coordinates of the room, so whatever moves, turns or removes a table takes it along: `move_item` and `remove_decor` on the server, `moveVisual` in the page. What one carries in edit mode is a copy that is cut out of the picture of the room (`items.copyOf`): it takes the chairs at the table along, too, and with their seats whoever sits on them.
- What a changed shader reads is in its list of `uniforms` from the start, with `value: null` until the file is there: three.js takes the list over when it makes the shader.
- What runs in every frame reuses its vectors and lists, and does nothing while nothing moves. Materials come from `materials.js`, so that they can be shared.

`window.__distraScene` lets tests and the console look into the running world (`world`, `people()`, `player()`, `rooms()`, `poseStats()`, ...).

## Models, textures, animations

Everything lies in `web/assets/` and is loaded when it is needed. `assets.js` asks again for a file that gets lost on the way (after 1, 3 and 10 seconds), and keeps what has come for the next opening. Sources and licences are listed in the `CREDITS.md` of each folder; the pictures in `places/` are our own.

| Folder | Content | Made with |
|---|---|---|
| `humans/` | people with skeleton, clothes and faces in two levels of detail; animation clips for men and women | `tools/assets/humans` from Microsoft Rocketbox (MIT) |
| `furniture/` | every piece of the catalogue and the things on desks, with seats, desk heights and contact shadows in `manifest.json` | `tools/assets/furniture` (Blender scripts) |
| `buildings/`, `materials/`, `nature/`, `sky/` | stone, plaster, wood, cloth, plants, sky and its light | `tools/assets/{buildings,materials,nature}`, Poly Haven and ambientCG (CC0) |
| `journey/` | the bus, the ferry and the land they pass | `tools/assets/journey` (rendered with Blender) |
| `places/` | pictures of what one can build | `tools/assets/places` (photographs of the running page) |

The tools are only needed to change the assets; their dependencies are never part of distRA.

## Supported browsers

- **Chromium** (Chrome, Edge, Brave): primary tested target; runs the full two-city E2E suite in CI (`tests/e2e/test_ui_e2e.py`).
- **Firefox & WebKit** (Safari engine): best-effort compatibility verified in CI by a bounded 3D smoke scenario (`tests/e2e/test_browser_compat.py`) covering startup, 3D scene render, 2D↔3D toggle interaction, and uncaught page errors.

Browser-specific rendering issues can differ by GPU driver and WebGL implementation; report console and page-error output when filing bugs.

## Tests

```bash
node --test tests/js/*.test.mjs                                   # plan, physics, replay, sync, chat, editing
python -m unittest tests.test_world_realtime tests.test_live_pose  # live server
python tests/e2e/test_ui_e2e.py                                    # two cities and real browsers (Chromium)
DISTRA_E2E_BROWSER=firefox python tests/e2e/test_browser_compat.py -v
DISTRA_E2E_BROWSER=webkit python tests/e2e/test_browser_compat.py -v
```
