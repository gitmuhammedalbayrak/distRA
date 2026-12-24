// Whether a man or a woman comes in when somebody has a name, but has not chosen a look. Only names that are clear are
// listed: Derya, Deniz or Umut can be both, and "arşivci" is no name at all.

const WOMEN = `
  arzu aslı asuman asya ayça ayfer aygül aygün ayla aylin aynur aysel aysun ayşe ayşegül ayten azra bahar banu başak belgin
  bengü beren berfin berivan berna berrin betül beyza birgül birsen buket burcu buse büşra canan cansel cansu cemile ceren
  ceyda çiğdem damla defne demet didem dilara dilek döndü duygu ebru ece ecrin eda ela elçin elif emel emine esin eslem esma
  esra eylül fadime fatma ferda feride fidan figen filiz fulya funda gamze gonca gökçe gönül gözde gül gülay gülbahar gülcan
  gülden gülnur gülsüm gülşah gülşen gülten hacer hale halime hande hanife hatice havva hayriye hilal hira hülya ışıl inci
  ipek irem jale kadriye kevser kübra lale leman leyla melahat melek melike melis melisa meltem meral merve meryem mine miray
  mualla mukaddes müge münevver müzeyyen nadide nalan naz nazan nazlı nebahat neriman nermin neslihan nesrin neşe nigar nihal
  nilay nilgün nilüfer nimet nisa nur nuray nurcan nurgül nurhan nurhayat nursel nurten oya öykü özge özlem pakize pelin
  perihan pervin pınar rabia remziye reyhan rukiye saadet safiye saliha satı seda selen selin selma semiha semra sena serap
  sevda sevgi sevil sevilay sevim sevinç sıla sibel simge sinem songül suna suzan şadiye şebnem şengül şerife şeyma şirin
  şule şükran tijen tuba tuğba tuğçe tülay tülin türkan ülkü ümmü ümran vesile vildan yağmur yasemin yeliz yeşim yıldız
  yurdagül zahide zehra zeliha zerrin zeynep zübeyde
`;
const MEN = `
  abdullah abdurrahman adem adnan ahmet akın ali alp alper anıl aras arda arif asım aslan ata atakan atilla aydın ayhan aykut
  aytaç barış batuhan bayram behçet bekir berat berk berkay bilal bora buğra burak burhan bülent bünyamin cahit can celal cem
  cemal cemalettin cemil cengiz cenk cevdet coşkun cumhur cüneyt çağatay çağlar çetin davut doğan doğukan dursun efe ekrem
  emin emir emirhan emrah emre ender enes engin ercan erdal erdem erdoğan eren ergün erhan erkan erol ersin ertan ertuğrul
  eyüp fahri faruk fatih ferhat ferit fevzi fikret fuat furkan galip gökhan gürbüz gürkan güven habip hakan halit haluk hamza
  harun hasan haydar hayrettin hayri hidayet hulusi hüseyin hüsnü ibrahim idris ihsan ilhami ilhan ilker ilyas ismail kaan
  kadir kamil kazım kemal kenan kerem kerim koray korkut kubilay kutay kürşat levent lokman lütfi macit mahir mahmut maksut
  mehmet melih mert mertcan mesut mete metin miraç mithat muammer muhammed muhammet muhsin murat musa mustafa muzaffer
  mücahit naci nail nazım necati necmettin nedim nevzat nihat niyazi nurettin nuri nurullah oğuz oğuzhan okan oktay onur
  orçun orhan osman ozan ömer önder özcan polat rahmi ramazan rasim recep refik remzi rıfat rıza ruhi sabri sadık sadi sait
  salih salim samet sami savaş sedat sefa sefer selahattin selami selçuk selim semih serdar serhan serhat serkan seyfi seyit
  sezai sinan soner suat süleyman şaban şahin şakir şenol şerafettin şevket şevki şükrü taha tahir tahsin talat tamer taner
  tarık tayfun tayyip tekin tevfik timur tolga tufan tuncay tunç turan turgay turgut turhan ufuk uğur ulaş utku ümit vedat
  vehbi veli veysel volkan yakup yalçın yasin yavuz yiğit yunus yusuf yücel zafer zekeriya zeki ziya
`;

const PLAIN = { ı: "i", ş: "s", ğ: "g", ç: "c", ö: "o", ü: "u" };
const fold = (text) => text.toLocaleLowerCase("tr").replace(/[ışğçöü]/g, c => PLAIN[c]);     // many write Ayse and Omer
const women = new Set(fold(WOMEN).match(/\S+/g));
const men = new Set(fold(MEN).match(/\S+/g));

/** "f", "m", or "" when the name does not say it. The first name counts: "Ayşe Yılmaz", "mehmet-bey". */
export function sexOf(name) {
  const [first = ""] = fold(String(name)).split(/[^a-z]+/).filter(Boolean);
  return women.has(first) ? "f" : men.has(first) ? "m" : "";
}
