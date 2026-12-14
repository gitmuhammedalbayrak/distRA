"""Classic and Ottoman-inspired book and letter templates (#52).

These are templates inspired by the tradition, not copies of historical documents. The data model is
the same as the modern written document (`doc_kind: "document"`, blocks); the classic look (frame,
seal and tughra areas, old paper) and right-to-left writing are only a view layer in `page_setup`
(`gorunum: "klasik"`, `yon: "rtl"`).
"""

from __future__ import annotations

from typing import Any

KUTUKOGLU = "Mübahat S. Kütükoğlu, Osmanlı Belgelerinin Dili (Diplomatik), İstanbul: Kubbealtı Neşriyatı, 1994."
TDV = "TDV İslâm Ansiklopedisi"


def _src(madde: str, slug: str) -> str:
    return f"{TDV}, \"{madde}\" maddesi: https://islamansiklopedisi.org.tr/{slug}"


def _lines(value: Any) -> list[str]:
    if isinstance(value, list):
        return [str(v).strip() for v in value if str(v).strip()]
    return [s.strip() for s in str(value or "").splitlines() if s.strip()]


def _cols(line: str, n: int) -> list[str]:
    parts = [p.strip() for p in line.split("|")]
    return (parts + [""] * n)[:n]


def _h(text: str, level: int = 1) -> dict[str, Any]:
    return {"type": "heading", "level": level, "align": "center", "runs": text}


def _p(text: str, align: str = "justify") -> dict[str, Any]:
    return {"type": "paragraph", "align": align, "runs": text}


def _seal_row(left: str, right: str) -> dict[str, Any]:
    return {"type": "table", "header": False, "borders": False, "role": "muhur", "rows": [[left, right]]}


# ----------------------------------------------------------------------------- books
def _ruznamce(f: dict[str, Any]) -> list[dict[str, Any]]:
    rows = [["Tarih", "Kayıt", "Tutar"]] + [_cols(x, 3) for x in _lines(f.get("kayitlar"))]
    return [_h(str(f.get("baslik") or "Rûznâmçe")), _p(f"Defterin tutulduğu yer: {f.get('yer') or '—'}", "center"),
            {"type": "table", "header": True, "rows": rows if len(rows) > 1 else rows + [["", "", ""]]},
            _seal_row("Kâtib", "Mühür")]


def _tahrir(f: dict[str, Any]) -> list[dict[str, Any]]:
    rows = [["Sıra", "Ad", "Hâne", "Not"]]
    rows += [[str(i), *_cols(x, 3)] for i, x in enumerate(_lines(f.get("kayitlar")), start=1)]
    return [_h(str(f.get("baslik") or "Tahrir Defteri")),
            _p(f"Yer: {f.get('yer') or '—'} · Tahrir tarihi: {f.get('tarih') or '—'}", "center"),
            {"type": "table", "header": True, "rows": rows if len(rows) > 1 else rows + [["1", "", "", ""]]},
            _p(f"Yekûn hâne: {len(rows) - 1}", "right"), _seal_row("Emîn", "Kâtib")]


def _muhimme(f: dict[str, Any]) -> list[dict[str, Any]]:
    blocks = [_h(str(f.get("baslik") or "Mühimme Defteri"))]
    for i, line in enumerate(_lines(f.get("kararlar")) or ["| Konu | Hüküm metni"], start=1):
        tarih, ozet, hukum = _cols(line, 3)
        blocks += [_h(f"{i}. {ozet or 'Hüküm'}", 3), _p(f"Tarih: {tarih or '—'}", "right"),
                   _p(hukum or "Hüküm ki ...")]
    return blocks


# ----------------------------------------------------------------------------- letters
def _arzuhal(f: dict[str, Any]) -> list[dict[str, Any]]:
    blocks = [_p(str(f.get("elkab") or "Devletlü, inâyetlü, merhametlü efendim hazretleri"), "center")]
    blocks += [_p(t) for t in _lines(f.get("metin")) or ["Arz-ı hâl ..."]]
    blocks.append(_p(str(f.get("kapanis") or "Ol bâbda emr ü fermân hazret-i men lehü'l-emrindir.")))
    blocks.append(_seal_row(str(f.get("tarih") or ""), f"Bende {f.get('arz_eden') or ''}".strip()))
    return blocks


def _tezkire(f: dict[str, Any]) -> list[dict[str, Any]]:
    blocks = [_h("Tezkire", 2), _p(f"Muhatap: {f.get('muhatap') or '—'}", "left")]
    blocks += [_p(t) for t in _lines(f.get("metin")) or ["..."]]
    blocks.append(_seal_row(str(f.get("tarih") or ""), str(f.get("yazan") or "Mühür")))
    return blocks


def _berat_duzeni(f: dict[str, Any]) -> list[dict[str, Any]]:
    return [
        {"type": "table", "header": False, "borders": True, "role": "tugra", "rows": [["Tuğra alanı"]]},
        _p(str(f.get("elkab") or "Elkab: muhatabın unvanları"), "center"),
        _h("Hitap ve metin", 3),
        *[_p(t) for t in _lines(f.get("metin")) or ["Nakil ve hüküm ..."]],
        _p(f"Tarih: {f.get('tarih') or '—'} · Mahal: {f.get('mahal') or '—'}", "right"),
        _seal_row("", "Mühür"),
    ]


KLASIK: dict[str, dict[str, Any]] = {
    "klasik_ruznamce": {
        "ad": "Rûznâmçe (günlük kayıt defteri)", "tur": "defter", "fn": _ruznamce,
        "alanlar": ["baslik", "yer", "kayitlar"],
        "aciklama": "Günü gününe tutulan kayıt defteri. Osmanlı defterhânesinde iki tahrir arasındaki günlük "
                    "işlemler (atamalar, nakiller) bu adla tutulurdu; sonraları maliyenin temel muhasebe "
                    "defterlerinin adı oldu. Satır biçimi: tarih | kayıt | tutar.",
        "kaynaklar": [_src("Defterhâne", "defterhane"), _src("Rûznâme", "ruzname"), KUTUKOGLU],
    },
    "klasik_tahrir": {
        "ad": "Tahrir defteri (sayım ve kayıt)", "tur": "defter", "fn": _tahrir,
        "alanlar": ["baslik", "yer", "tarih", "kayitlar"],
        "aciklama": "Bir yerin hâne, nüfus ve gelirlerinin sayılıp yazıldığı defter. Ayrıntılı (mufassal) ve "
                    "özet (icmal) türleri vardı; kayıtları kesin delil sayılırdı. Satır biçimi: ad | hâne | not.",
        "kaynaklar": [_src("Defterhâne", "defterhane"), _src("Defter", "defter"), KUTUKOGLU],
    },
    "klasik_muhimme": {
        "ad": "Mühimme tarzı karar defteri", "tur": "defter", "fn": _muhimme,
        "alanlar": ["baslik", "kararlar"],
        "aciklama": "Dîvân-ı Hümâyun'da alınan önemli kararların suretlerinin sırayla yazıldığı defterlerden "
                    "esinlenir: her karar numaralı bir başlık, tarih ve hüküm metninden oluşur. "
                    "Satır biçimi: tarih | özet | hüküm.",
        "kaynaklar": [_src("Defter", "defter"), _src("Ahkâm Defteri", "ahkam-defteri"), KUTUKOGLU],
    },
    "klasik_arzuhal": {
        "ad": "Arzuhal (dilekçe)", "tur": "yazi", "fn": _arzuhal,
        "alanlar": ["elkab", "metin", "kapanis", "tarih", "arz_eden"],
        "aciklama": "Üst makama sunulan dilek ya da şikâyet yazısı: elkab (hitap), arz edilen hâl, kalıp "
                    "kapanış ve arz edenin adı. Ferman ve beratların çoğu bir arzuhal üzerine yazılırdı.",
        "kaynaklar": [_src("Arz", "arz--osmanli"), _src("Ferman", "ferman"), KUTUKOGLU],
    },
    "klasik_tezkire": {
        "ad": "Tezkire (kısa resmî not)", "tur": "yazi", "fn": _tezkire,
        "alanlar": ["muhatap", "metin", "tarih", "yazan"],
        "aciklama": "Bir daireden ötekine gönderilen kısa resmî not. Örneğin onaylanan bir berat için "
                    "beratı yazacak kaleme berat tezkiresi gönderilirdi.",
        "kaynaklar": [_src("Berat", "berat--belge"), KUTUKOGLU],
    },
    "klasik_berat_duzeni": {
        "ad": "Ferman ve berat tarzı yazı düzeni", "tur": "yazi", "fn": _berat_duzeni,
        "alanlar": ["elkab", "metin", "tarih", "mahal"],
        "aciklama": "Tuğra alanı, elkab, hitap ve metin, tarih ve mahal ile mühür bölümlerinden oluşan düzen. "
                    "Gerçek tuğra ya da mühür çizilmez; yalnızca yerleri ayrılır.",
        "kaynaklar": [_src("Ferman", "ferman"), _src("Berat", "berat--belge"), KUTUKOGLU],
    },
}


def klasik_bilgi() -> dict[str, dict[str, Any]]:
    """Template descriptions for the UI (without the functions)."""
    return {k: {kk: vv for kk, vv in v.items() if kk != "fn"} for k, v in KLASIK.items()}
