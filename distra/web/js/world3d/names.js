// How names of the world are shown. They are often written like file names and without Turkish letters
// ("calisma-odasi"); the usual words of offices, houses and documents get their letters back.

const WORDS = `açık araştırma arşiv arşivi atölye atölyesi aylık bahçe bahçesi bakım başkan başkanlık başkanlığı beyliği bölüm bölümü
  bütçe çalışma çay çocuk danışma dilekçe dolabı dolapları dükkân düzen eğitim geliştirme giriş görev görevler görüş görüşme günlük güvenlik haftalık
  hazırlık iş işler işletme kağıt katı kayıt kayıtlar kaynakları kişi köşe köşesi köşkü konağı kütüphane kütüphanesi mağaza masası masaları müdür
  müdürlük müdürlüğü mühendis mühendislik müşteri müşteriler müze mutfağı notları odası öğrenci öğretmen ödeme ödemeler özel özet
  planı rafları salonları sağlık sarayı satın satış satışlar sipariş siparişler sözleşme sözleşmeler şef şefi şehir şehri şikayet şube şubesi tanıtım
  tasarım teşhir toplantı toplantısı tutanağı türkiye üretim ürün ürünler üst yayın yayınları yazı yazıcı yazılım yazışma yazışmalar yıllık yönetici yönetim
  yönetmelik
  alışveriş anlaşma anlaşması ayrıntı ayrıntılar ayrıntıları başvuru başvurusu çalışanlar çalışmaları çizelge çizelgesi çizim çizimler değerlendirme dilekçesi
  dosyası düzeni faturaları faturası föyü geçmiş gündem gündemi gözlem günlüğü hakkında hoş ihtiyaç ihtiyaçlar iletişim kararı kararları karşılaştırma kaydı kılavuz kılavuzu
  kısa kitabı koşulları kullanım kullanımı maaş maaşlar menü menüsü önemli öneri öneriler örnek öykü öyküsü özeti özgeçmiş rüzgâr rüzgârın şablon şarkı şarkısı
  şirket sonuç sonuçları sözleşmesi süreç süreçler taslağı teşekkür tutanakları ücret ücretler üyeler üyeleri yapılacaklar yazısı yazıları yönergesi zarfı
  departmanı güvence kuralları reçete reçetesi
  şubat mayıs ağustos eylül kasım aralık salı çarşamba perşembe gün günü günler yıl yılı kış doğum yolculuğu büyük küçük geniş güney doğu batı kırmızı yeşil
  açıklama açıklamaları akıllı aşama aşamalar bağlantı bağlantılar borç borçlar bütçeler çağrı çağrılar çalışan çözüm çözümler döküm dökümü düşünce düşünceler fotoğraf
  fotoğraflar güncel güncelleme ilaç ilaçlar işçi işçiler kasası kişiler kişisel klasörü koşul koşullar kültür laboratuvarı lambası müzik ölçü ölçüler ölçüm sürüm sürümü şartname
  şartnamesi şifre şifreler takım takımı taşıma tedarikçi tedarikçiler ulaşım üretici üreticiler
  ağaç asansör büfe çarşı çatı çeşme çıkış çiçek fırın güneş ırmak kapı kapısı karşılama köprü köprüsü kuaför meydanı ocağı yalı yıldız`.split(/\s+/);

const UNNAMED = "disk0";      // the region of a city to which nobody has given a name (distra init)
/** New furniture is called after its model (furniture_catalog.py); people say it the other way round. */
const PIECES = { "masa-calisma-kucuk": "calisma-masasi", "masa-yonetici": "yonetici-masasi", "masa-toplanti": "toplanti-masasi", "dolap-arsiv": "arsiv-dolabi", "dolap-gardrop": "gardırop" };
const PLAIN = { ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u", â: "a" };
const bare = (word) => word.replace(/[çğıöşüâ]/g, c => PLAIN[c]);
const KNOWN = new Map(WORDS.map(w => [bare(w), w]));

/** "ana-oda" -> "Ana oda", "calisma-odasi" -> "Çalışma odası" */
export function pretty(name) {
  if (name === UNNAMED) return "Şehir";
  const text = String(name || "").replace(/^(?:masa|dolap)(?:-[a-z]+)+/, model => PIECES[model] || model).replace(/[-_]+/g, " ").trim()
    .replace(/[a-z]+/gi, (word, at, all) => {
      const alone = !/\p{L}/u.test(all[at - 1] || "") && !/\p{L}/u.test(all[at + word.length] || "");
      const known = alone && KNOWN.get(word.toLowerCase());
      if (!known || word !== word.toLowerCase() && !/^[A-Z][a-z]+$/.test(word)) return word;
      return word[0] === word[0].toLowerCase() ? known : known.charAt(0).toLocaleUpperCase("tr") + known.slice(1);
    });
  return text.charAt(0).toLocaleUpperCase("tr") + text.slice(1);
}

/**
 * What a person is called on the page: "ali_veli" -> "Ali Veli". Nobody guesses the letters of a name ("cay" can be Çay or
 * Cay), and the city knows them by the name as it is.
 */
export const personName = (actor) => String(actor || "").replace(/[-_]+/g, " ").trim().replace(/(^|\s)\p{L}/gu, c => c.toLocaleUpperCase("tr"));
