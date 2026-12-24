// The people of the 3D world: which Rocketbox avatar becomes which look.
//   scale     makes people differ in height (the avatars of one sex all share one skeleton)
//   bareSkin  bones besides those of the hands on which skin shows (neckline, legs, insteps)
//   blotchy   the hair painted on the head has light partings and black hollows
//   cropped   the hair is so short that the painted one is enough: hair cards would only show their borders
//   headwear  the head wears a scarf instead of hair, and the cards are its fringe
//   hem       height in metres down to which a tunic covers the trousers
const man = (id, source, label, more) => ({ id, set: "m", source, label, scale: 1, ...more });
const woman = (id, source, label, more) => ({ id, set: "f", source, label, scale: 1, ...more });

export const LOOKS = [
  man("m01", "Professions/Business_Male_01", "Siyah takım", { tags: ["takim"], scale: 0.99 }),
  man("m02", "Professions/Business_Male_02", "Lacivert takım", { tags: ["takim"], scale: 0.975 }),
  man("m03", "Professions/Business_Male_04", "Haki yelek", { tags: ["ofis"], scale: 0.985 }),
  man("m04", "Professions/Business_Male_06", "Beyaz gömlek", { tags: ["ofis"], scale: 1.005 }),
  man("m05", "Adults/Male_Adult_02", "Bej kazak", { tags: ["gunluk"], scale: 0.965 }),
  man("m06", "Adults/Male_Adult_03", "Tüvit ceket", { tags: ["ofis"], scale: 0.98, cropped: true }),
  man("m07", "Adults/Male_Adult_07", "Gri ceket, kot", { tags: ["gunluk"], scale: 1.015, blotchy: true }),
  man("m08", "Adults/Male_Adult_08", "Açık mavi gömlek", { tags: ["ofis"], scale: 0.955, blotchy: true }),
  man("m09", "Professions/Security_Male_01", "Güvenlik üniforması", { tags: ["gorevli"], scale: 1.01 }),
  woman("f01", "Professions/Business_Female_01", "Koyu takım, beyaz gömlek", { tags: ["takim"], scale: 0.965, bareSkin: /Calf|Foot|Toe/ }),
  woman("f02", "Professions/Business_Female_02", "Bordo ceket, gözlük", { tags: ["takim"], scale: 0.95 }),
  woman("f03", "Professions/Business_Female_04", "Çizgili takım", { tags: ["takim"], scale: 0.98, bareSkin: /Spine/ }),
  woman("f04", "Adults/Female_Adult_06", "Başörtüsü, zeytin tunik", { tags: ["gunluk"], scale: 0.94, bareSkin: /Foot|Toe/, headwear: true, hem: 0.42 }),
  woman("f05", "Adults/Female_Adult_05", "Pembe ceket, kot", { tags: ["gunluk"], scale: 0.96, bareSkin: /Calf|Foot|Toe/ }),
  woman("f06", "Adults/Female_Adult_09", "Uzun hırka", { tags: ["gunluk"], scale: 0.975, bareSkin: /Spine|Foot|Toe/ }),
  woman("f07", "Adults/Female_Adult_14", "Bej hırka", { tags: ["ofis"], scale: 0.955 }),
  woman("f08", "Adults/Female_Adult_15", "Mavi gömlek, etek", { tags: ["ofis"], scale: 0.99, bareSkin: /Spine|Thigh|Calf|Foot/ }),
];
