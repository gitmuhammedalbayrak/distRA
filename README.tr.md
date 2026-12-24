<div align="center">

# distRA

**Bilişim yönetişimini bir üst seviyeye çıkarmak ve AI ajanları etkin kullanıma çekmek için tasarlanmış, dünyanın mekânsal dijital ikizi.**

*Klasör içinde klasör olmaz. Katı tipli mekânsal ontoloji (`Ülke → Arazi → Beylik → Saray/Bina → Kat → Oda → Masa/Dolap → Klasör → Dosya → Evrak`), kalıcı AI personel & yetki yönetimi ve boot edilebilir Debian VM.*

[![CI](https://github.com/gitmuhammedalbayrak/distRA/actions/workflows/ci.yml/badge.svg)](https://github.com/gitmuhammedalbayrak/distRA/actions/workflows/ci.yml)
[![License: MIT](https://github.com/gitmuhammedalbayrak/distRA/blob/main/LICENSE)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-blue.svg)](https://www.python.org/downloads/)

[English](README.md) | [Türkçe](README.tr.md)

</div>

---

## 3B dünya

![Bir distRA şehri: odada konuşan insanlar](docs/img/world3d.jpg)

`python3 -m distra gui` dünyanızı 3B açar: sokaklar, binalar, döşenmiş odalar ve o anda içlerinde olan insanlar ile AI personel.

- **Herkes herkesi bulunduğu yerde görür;** aynı şehirde de, başka bir bilgisayardan gelen ziyaretçi olarak da: yürürken, otururken, yazarken, konuşurken.
- **Durduğunuz yerde konuşun:** `Enter` ile yazın, `/f` ile fısıldayın, `/b` ile bütün binaya seslenin ya da mikrofonu açın. Ses uzaklaştıkça kısılır.
- **Oturun, masayı açın, evrak okuyun ve yazın:** `E` ya da tıklama; boş bir masaya AI personel de alabilirsiniz.
- **Kurun:** oda, kat, bina, kafe, kütüphane ve eşyalar katalogda (`B`).
- İnternetsiz ve ekran kartsız da çalışır; görüntü kalitesi bilgisayara göre ayarlanır.

Tuşlar, kalite düzeyleri ve yapısı: **[docs/WORLD3D.md](docs/WORLD3D.md)**.

---

## Temel Felsefe

Klasik işletim sistemleri tüm dünyayı sonsuz derinlikteki **iç içe klasörlere** sıkıştırır. **distRA** bu yaklaşımı reddeder:

- **Hiçbir nesne kendi türünden bir nesneyi barındıramaz** (dosya içinde dosya, klasör içinde klasör, oda içinde oda, masa içinde masa olmaz).
- **Her oturum bir Odadır (`oda`):** İnsanlar ve AI ajanlar aynı odaya girip kendi **Masa**larını atar, ortak panoda haberleşir ve **Evrak**larını masa üstüne veya dolaptaki klasörlere bırakır.
- **Disk üzerinde tamamen düz depolama:** `evrak_store/` altında iç içe klasör yoktur; tüm içerik düz `.dat` dosyaları ve SQLite WAL kayıt defteri olarak tutulur.
- **Sağ-tık kontratı (`allowed_children_for`):** Arayüz hangi mekândaysa yalnızca o mekâna uygun öğelerin üretilmesine izin verir.

### Modern yönetim terimleri (v0.9)

Kayıtlı tür adları değişmez; eski dünyalar aynen açılır. CLI, MCP, arayüz ve yollar (`sehir:istanbul` gibi) modern ülke–şehir terimlerini de kabul eder:

| Kayıtlı | Modern takma ad | Arayüzde |
|---|---|---|
| `arazi` | `bolge` | Bölge |
| `beylik` | `sehir` | Şehir (Kök Yönetim) |
| `saray` | `yonetim_merkezi` | Yönetim Merkezi |
| `evrak` | `belge` | Belge |
| rol `egemen` | `admin` | Sistem Yöneticisi |
| rol `sahip` | `yonetici` | Yönetici |
| rol `esya_sahibi` | `sorumlu` | Sorumlu |
| rol `ziyaretci` | `misafir` | Misafir |

`kernel.transfer_governance()`, `transfer_crown()`'un (taç devri) modern adıdır; `bootstrap_world()` `bolge=`, `sehir=`, `yonetim_merkezi=` ve `admin=` parametrelerini de alır.

Ayrıntılı mimari, yetki/ziyaretçi modeli (`Beylik = Root`, `Saray = Root User`, `Bina = Normal User`, `Kat = Workarea`, `Oda = Oturum`, eşya sahipliği) ve Debian dağıtım yol haritası için: **[docs/ARCHITECTURE.tr.md](docs/ARCHITECTURE.tr.md)** ([English](docs/ARCHITECTURE.md)).

Kararlı entegrasyon yüzeyleri (`/api/v1`, MCP araçları, CLI, evrak şeması) ile sürümleme ve kullanımdan kaldırma politikası: **[docs/API.md](docs/API.md)**. `/api/gui/*` iç kullanımdır, kararlı API değildir.

---

## Hızlı Başlangıç

```bash
git clone https://github.com/gitmuhammedalbayrak/distRA.git
cd distRA

./bin/distra --root ./distra_world init
./bin/distra --root ./distra_world shell
```

## AI Ajanlar İçin CLI (`--json`) ve MCP Sunucusu

```bash
./bin/distra --root ./distra_world --actor ajan-1 --kind agent --json \
  join /turkiye/disk0/ana-beylik/saray/kat-1/ana-oda --masa ajan-1-masasi --create-masa
```

MCP uyumlu herhangi bir ajanı bağlamak için:
```json
{
  "mcpServers": {
    "distra": {
      "command": "/path/to/distRA/bin/distra-mcp",
      "env": {
        "DISTRA_ROOT": "/path/to/distRA/distra_world"
      }
    }
  }
}
```

## Yenilikler (v0.5.0 – v0.7.0)

- **3D Mekânsal Editör & Katalog:** Sims benzeri tepe kamerası (`[U]`), kesit duvarlar, köşe sürükleme ile bina boyutlandırma ve eşya taşıma/döndürme (`[X]`/`[R]`).
- **Kâğıt-Doğal Evraklar:** Tablo defterleri (AI kenar önerileri, CSV/XLSX), mektup/mühürlü zarf/kartpostal, dilekçe, tutanak ve kontrol föyü.
- **Bilgisayarlar Arası Seyahat & Sosyal Mekânlar:** Otobüs/gemi hatları, HMAC ziyaretçi doğrulama, odalara izole canlı sohbet balonları, varsayılan kapalı WebRTC ses, tek katlı sosyal kafe ve salt-okunur halk kütüphanesi.
- **v0.7.0 — Stabilizasyon & Performans:** İş parçacığı başına SQLite bağlantı havuzu ve indeksler (büyük dünyada `/api/gui/state` p95 ~%90 daha hızlı), iki bilgisayarlı stabilizasyon testleri ve ölçüm betiği ([`docs/BENCHMARKS_v0.7.0.md`](docs/BENCHMARKS_v0.7.0.md)), 3D otobüs durağı ile uzak dünyayı 3D gezme ve eşyaları yerinde tutan asimetrik duvar boyutlandırma.

## Yenilikler (v0.8.0 – v1.2.0)

Güvenli ağ varsayılanları ve konteyner/Rancher paketi, evrak akışı ve formüllü çalışma kâğıdı, resmî yazışma ve arşiv, muhasebe defterleri, kararlı API, oda içinde canlı konum ve duvar görev panosu. Ayrıntılar: [sürüm notları](docs/releases/v1.2.0.md).

## Yenilikler (v1.4.0)

Yeni 3B dünya: iskeletli, yüzü olan insanlar, gerçekçi oda ve sokaklar, sandalyeye oturma, şehirler arasında da anlık konum ve odada sohbet. Ayrıntılar: [sürüm notları](docs/releases/v1.4.0.md).

## Operasyonlar ve yedekleme

Masaüstünde **Operasyonlar** düğmesi yerel dünyadaki odaları, aktif oturumları ve
görevleri gösterir. Panel açıkken liste 15 saniyede bir yenilenir. Belge adına,
sahibine veya içeriğine göre arama yapabilirsiniz. **Yenile** ile görev listesine dönün.

```sh
distra --root ./distra_world --actor hakan operations
distra --root ./distra_world --actor hakan search "rapor"
distra --root ./distra_world --actor hakan report workload
```

`operations` çıktısındaki pano kimliğini kullanarak aynı odada yazma yetkisi olan
kayıtlı personele `assign` ile görev verin. Sorumlu personel `draft-task` ile kendi
Ollama sunucusundan taslak isteyebilir. Sonuç `complete` ile kaydedilir.
`directory` komutu kayıtlı rotalardaki sunuculara aktör adını göndererek görünür mekânları listeler.

Yedek almadan önce dünyaya yazan tüm süreçleri durdurun. Yedek klasöründe ağ
ve mühür anahtarları ile sağlayıcı ayarları şifrelenmeden saklanabilir. Erişimi
sınırlı bir konum seçin. Geri yüklemede yalnızca güvendiğiniz yedekleri kullanın.

```sh
distra --root ./distra_world backup ./yedek-01
distra --root ./kurtarilan restore ./yedek-01
```

Her iki komut da yeni bir hedef dizin gerektirir. Geçmiş karşılaştırması ve
eklenti örnekleri için [komut başvurusuna](docs/API.md#local-operations-and-recovery) bakın.

## Otomatik geçmiş ve şehirler arası eşitleme

`timeline` açık kaldığı sürece değişen dünyayı belirtilen aralıkla denetler.
Aşağıdaki örnekte her beş dakikada bir kontrol yapılır. 48 kayıt dolduğunda
eski sürümler korunur ve işlem durur. Kayıtlar tam kopyadır. Yeterli disk alanı
ve erişimi kısıtlı, boş bir arşiv dizini kullanın.

```sh
distra --root ./distra_world timeline ./gecmis --every 300 --limit 48
distra timeline-list ./gecmis
distra --root ./kurtarilan restore ./gecmis/KAYIT_ADI
```

Geri yükleme o anki odaları, masaları ve evrakları yeni bir dünyada açar.
SQLite ile harici dosyaların ortak bir işlemi yoktur. Kesin bir geçiş noktası
için yazan süreçleri durdurup tek seferlik yedek alın.

Birden fazla bilgisayarda çalışırken yalnızca yetkili kullanıcıların eriştiği,
atomik yeniden adlandırma ve kilitleme destekleyen bir dosya paylaşımı kullanın.
Dünya durdurulduktan sonra `sync-push` ile yeni sürümü yayımlayın.
Diğer bilgisayarda `sync-follow` ile sürümleri yerel arşive alabilir,
`sync-pull` ile istediğiniz sürümü yeni bir dizinde açabilirsiniz.
Çakışan sürümler otomatik birleştirilmez. [Eşitleme rehberi](docs/SYNC.md)
paylaşım koşullarını ve çakışma durumunda yapılacakları açıklar.

Kurulu uygulamaları `distra apps` ile listeleyin. `distra app` işletim sistemi
yetkilerinizle Python kodu çalıştırır. Yalnızca güvendiğiniz paketleri kullanın.
[Örnek eklenti ve çağrı biçimi](docs/APPS.md)

## Önyüklenebilir kalıp

`distro/build_image.sh` Debian Bookworm tabanını hazırlar. CI'daki
`distro/build_fedora_box.sh` bu tabanı GNOME Kutular için önyüklenebilir ISO
olarak paketler ve veri diskini QCOW2 biçimine dönüştürür.

## Testler

```bash
node --check distra/web/js/*.js
python3 -m unittest discover -s tests -v
```
