# People

People and movements are derived from the
[Microsoft Rocketbox Avatar Library](https://github.com/microsoft/Microsoft-Rocketbox).
Copyright (c) 2020 Microsoft, published under the MIT License; the full text is in `LICENSE-rocketbox.txt`.

Changes: converted from FBX to glTF, rounder outlines and a simple far version, textures scaled down and stored as WebP,
occlusion and roughness computed for physically based light, hair shaded as one volume, dark cloth and hair made
lighter, orange skin, reddened lids and scalps made paler, hands and necklines given the hue of the face, blotches in the
painted hair of `m07` and `m08` evened out, resting faces a little friendlier, clothes that lie over each other fitted so
that they do not cut through; the radio, baton and pistol of the security guard, a lock of hair across the face of `f05`
and the hair cards of `m06` left out. Movements were cut, made to loop, reduced to fewer keys and freed from their way
through the room; the way is kept in `manifest.json`. The arms in `type`, `read`, `greet` and `point` are ours.
`tools/assets/humans/build.mjs` repeats all steps.

| file | look | avatar in `Assets/Avatars` |
|---|---|---|
| `m01` | Siyah takım | `Professions/Business_Male_01` |
| `m02` | Lacivert takım | `Professions/Business_Male_02` |
| `m03` | Haki yelek | `Professions/Business_Male_04` |
| `m04` | Beyaz gömlek | `Professions/Business_Male_06` |
| `m05` | Bej kazak | `Adults/Male_Adult_02` |
| `m06` | Tüvit ceket | `Adults/Male_Adult_03` |
| `m07` | Gri ceket, kot | `Adults/Male_Adult_07` |
| `m08` | Açık mavi gömlek | `Adults/Male_Adult_08` |
| `m09` | Güvenlik üniforması | `Professions/Security_Male_01` |
| `f01` | Koyu takım, beyaz gömlek | `Professions/Business_Female_01` |
| `f02` | Bordo ceket, gözlük | `Professions/Business_Female_02` |
| `f03` | Çizgili takım | `Professions/Business_Female_04` |
| `f04` | Başörtüsü, zeytin tunik | `Adults/Female_Adult_06` |
| `f05` | Pembe ceket, kot | `Adults/Female_Adult_05` |
| `f06` | Uzun hırka | `Adults/Female_Adult_09` |
| `f07` | Bej hırka | `Adults/Female_Adult_14` |
| `f08` | Mavi gömlek, etek | `Adults/Female_Adult_15` |

`clips_m.glb` and `clips_f.glb` come from `Assets/Animations`; `tools/assets/humans/moves.mjs` names the source of each clip.
