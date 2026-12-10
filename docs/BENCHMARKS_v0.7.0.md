# distRA v0.7.0 Stabilizasyon ve Performans Ölçümü (#25)

## Ortam ve Koşullar
- **Karşılaştırılan sürümler:** `v0.6.0` baz ölçümü (iş parçacığı başına her sorguda yeni SQLite bağlantısı + her istekte `PRAGMA journal_mode = WAL` + oda başına tekrarlı `decor` dosya okuması) vs `v0.7.0` aday sürümü
- **Çalışma ortamı:** Linux 6.18.65-x86_64, Python 3.12.16 (saf stdlib), 2 vCPU
- **Veri boyutları:**
  - *Küçük dünya:* 1 ek bina, 1 kat, kat başına 2 oda, 5 belge
  - *Büyük dünya:* 4 ek bina, bina başına 2 kat, kat başına 3 oda (toplam 24 ek oda), 40 belge
  - *İki düğümlü akış:* Host A (`turkiye/marmara/istanbul`, kütüphane + kafe) ↔ Host B (`ozbekistan/taskent-b/taskent`), her iki uçta `strict_acl=True`
- **Tekrar sayısı:** Her ölçümde 1 soğuk (cold) + **20 sıcak (warm)** yineleme

## Tekrarlanabilir Çalıştırma

```bash
python3 scripts/benchmark_two_node.py --label v0.7.0 --iterations 20
python3 -m unittest tests/test_stabilization_and_perf.py -v
```

## Uygulanan Darboğaz İyileştirmeleri
1. **İş parçacığı düzeyinde SQLite bağlantı havuzu (`distra/kernel.py`):** `_get_conn()`, `_BorrowedConnection`, iç içe `SAVEPOINT` destekli `_tx()` ve tek seferlik bağlantı `PRAGMA` başlatımı; `nodes(node_type)`, `sessions(oda_id, status)` ve `grants(node_id, actor)` indeksleri.
2. **Önbellekli dekor okuması (`distra/spatial_layout.py`, `distra/gui.py`):** `_build_world_map` ve `validate_floorplan_resize` içinde `room_decor.json` oda başına tekrar okumak yerine çağrı başına tek sefer okunup `get_room_layout(..., decor_map=...)` ile paylaşılıyor.

## Önce / Sonra Karşılaştırması (ms)

| Akış | v0.6.0 Medyan | v0.7.0 Medyan | v0.6.0 p95 | v0.7.0 p95 | p95 İyileşme |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `/api/gui/state` (Küçük dünya) | 53.698 | 5.962 | 60.183 | 6.775 | **%88.7 daha hızlı** |
| `/api/gui/state` (Büyük dünya, 4 bina / 40 belge) | 286.787 | 21.538 | 309.517 | 25.513 | **%91.8 daha hızlı** |
| Tablo Defteri + AI Öneri (reddet & onayla) | 217.223 | 30.938 | 252.054 | 33.937 | **%86.5 daha hızlı** |
| Kütüphanede Ayrı Nüsha Yayımlama | 33.944 | 6.892 | 42.027 | 7.903 | **%81.2 daha hızlı** |
| Bilgisayarlar Arası Misafir Varışı (`embark`) | 87.544 | 33.835 | 101.157 | 40.210 | **%60.3 daha hızlı** |
| Misafir Yayımlı Nüshayı Okuma | 15.563 | 11.616 | 18.316 | 12.464 | **%31.9 daha hızlı** |
| SSE Anlık Durum + Sohbet + Dönüş | 40.034 | 16.092 | 45.357 | 18.845 | **%58.5 daha hızlı** |

## Soğuk (Cold) ve Kaynak Bulguları
- Büyük dünyada soğuk başlangıç `/api/gui/state` süresi **283.763 ms → 21.580 ms**'ye indi.
- 21 ardışık ziyaret/ayrılış/SSE döngüsü ve sunucu yeniden başlatma sonrasında açık SSE oda aboneliği sayısı **0** kaldı (sızıntı ve yinelenen oturum yok).
- Çalıştırılan tüm ana akışlarda gerileme gözlenmedi; tüm p95 değerleri %20 hedefinin oldukça üzerinde iyileşti.
