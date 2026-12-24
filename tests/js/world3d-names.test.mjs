import test from "node:test";
import assert from "node:assert/strict";
import { pretty } from "../../distra/web/js/world3d/names.js";

test("names of the world read like Turkish", () => {
  const shown = {
    "ana-oda": "Ana oda", giris: "Giriş", "calisma-odasi": "Çalışma odası", "okuma-salonu": "Okuma salonu",
    kutuphane: "Kütüphane", atolye: "Atölye", "is-gelistirme": "İş geliştirme", istanbul: "İstanbul", "kat-1": "Kat 1",
    "Toplanti_Odasi": "Toplantı Odası", yazilim: "Yazılım", "insan kaynaklari": "İnsan kaynakları",
    disk0: "Şehir", "2027-subat-olcum": "2027 şubat ölçüm", "Kucuk Salon": "Küçük Salon", "cay-ocagi": "Çay ocağı", "sakin-koy": "Sakin koy",
    "masa-calisma-kucuk-4": "Çalışma masası 4", "dolap-arsiv": "Arşiv dolabı", "dolap-gardrop": "Gardırop", "masa-lambasi": "Masa lambası",
  };
  for (const [name, text] of Object.entries(shown)) assert.equal(pretty(name), text);
  assert.deepEqual(["kat-1", "ana-oda", "giris"].map(pretty), ["Kat 1", "Ana oda", "Giriş"], "also when a list is gone through");
});

test("other words, names with Turkish letters and abbreviations stay as they are", () => {
  for (const [name, text] of [["Şeyma'nın odası", "Şeyma'nın odası"], ["IS", "IS"], ["disk-us", "Disk us"], ["çayodasi", "Çayodasi"], ["", ""], [null, ""], ["r2d2", "R2d2"]]) {
    assert.equal(pretty(name), text);
  }
});
