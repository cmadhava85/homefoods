/**
 * Suggest a Tamil dish name from an English / Tanglish one, word by word, for common South
 * Indian dishes. Returns null unless every word is known, so we never show a half-English guess.
 */
const DISH_WORDS: Record<string, string> = {
  sambar: "சாம்பார்",
  sambhar: "சாம்பார்",
  rasam: "ரசம்",
  rice: "சாதம்",
  sadam: "சாதம்",
  saadam: "சாதம்",
  sadham: "சாதம்",
  curd: "தயிர்",
  thayir: "தயிர்",
  idli: "இட்லி",
  idly: "இட்லி",
  dosa: "தோசை",
  dosai: "தோசை",
  chapathi: "சப்பாத்தி",
  chapati: "சப்பாத்தி",
  chappathi: "சப்பாத்தி",
  poriyal: "பொரியல்",
  kootu: "கூட்டு",
  koottu: "கூட்டு",
  biryani: "பிரியாணி",
  briyani: "பிரியாணி",
  dal: "பருப்பு",
  dhal: "பருப்பு",
  paruppu: "பருப்பு",
  pongal: "பொங்கல்",
  vada: "வடை",
  vadai: "வடை",
  upma: "உப்புமா",
  uppuma: "உப்புமா",
  parotta: "பரோட்டா",
  porotta: "பரோட்டா",
  kuzhambu: "குழம்பு",
  kulambu: "குழம்பு",
  curry: "கறி",
  kari: "கறி",
  chicken: "சிக்கன்",
  mutton: "மட்டன்",
  fish: "மீன்",
  meen: "மீன்",
  egg: "முட்டை",
  muttai: "முட்டை",
  lemon: "எலுமிச்சை",
  tamarind: "புளி",
  puli: "புளி",
  puliyodharai: "புளியோதரை",
  puliyogare: "புளியோதரை",
  coconut: "தேங்காய்",
  thengai: "தேங்காய்",
  tomato: "தக்காளி",
  thakkali: "தக்காளி",
  veg: "காய்கறி",
  vegetable: "காய்கறி",
  meals: "சாப்பாடு",
  meal: "சாப்பாடு",
  sapadu: "சாப்பாடு",
  saapadu: "சாப்பாடு",
  payasam: "பாயசம்",
  appalam: "அப்பளம்",
  keerai: "கீரை",
  kesari: "கேசரி",
  puri: "பூரி",
  poori: "பூரி",
  idiyappam: "இடியாப்பம்",
  paniyaram: "பணியாரம்",
  adai: "அடை",
  uthappam: "ஊத்தப்பம்",
  oothappam: "ஊத்தப்பம்",
  milk: "பால்",
  pal: "பால்",
  kurma: "குருமா",
  korma: "குருமா",
  masala: "மசாலா",
  ghee: "நெய்",
  onion: "வெங்காய",
  vengaya: "வெங்காய",
  potato: "உருளைக்கிழங்கு",
  urulai: "உருளைக்கிழங்கு",
  brinjal: "கத்தரிக்காய்",
  kathirikai: "கத்தரிக்காய்",
  beans: "பீன்ஸ்",
  cabbage: "முட்டைக்கோஸ்",
  carrot: "கேரட்",
  ragi: "கேழ்வரகு",
  millet: "சிறுதானிய",
  kambu: "கம்பு",
  kali: "களி",
  koozh: "கூழ்",
  mor: "மோர்",
  buttermilk: "மோர்",
  pickle: "ஊறுகாய்",
  oorugai: "ஊறுகாய்",
  chutney: "சட்னி",
  podi: "பொடி",
  fry: "வறுவல்",
  varuval: "வறுவல்",
  gravy: "கிரேவி",
  sweet: "இனிப்பு",
  plain: "வெள்ளை",
  white: "வெள்ளை",
  mini: "மினி",
  and: "&",
  with: "+",
};

export function suggestTamilDishName(english: string): string | null {
  const tokens = english
    .toLowerCase()
    .split(/(\s+|[+&,/()-])/)
    .filter((t) => t.trim() !== "");
  const out: string[] = [];
  let words = 0;
  for (const tok of tokens) {
    if (/^[+&,/()\-]$/.test(tok) || /^\d+$/.test(tok)) {
      out.push(tok);
      continue;
    }
    const ta = DISH_WORDS[tok];
    if (!ta) return null;
    out.push(ta);
    words += 1;
  }
  if (!words) return null;
  return out
    .join(" ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/\s+,/g, ",")
    .replace(/\s+/g, " ")
    .trim();
}
