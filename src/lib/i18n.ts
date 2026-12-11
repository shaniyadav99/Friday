// Spoken / shown phrases in FRIDAY's chosen language (ROADMAP C4 — no more hard-coded Hindi).
// 'hi' = Devanagari Hindi (best for the Indian female TTS voice), 'en' = English, 'hinglish' = Roman Hindi-English.

export type Lang = 'hi' | 'en' | 'hinglish';

type Vars = Record<string, string>;
type Phrase = Record<Lang, (v: Vars) => string>;

const PHRASES = {
  callingWaVideo: { hi: (v) => `${v.boss}, ${v.who} को WhatsApp वीडियो कॉल लगा रही हूँ।`, en: (v) => `${v.boss}, video calling ${v.who} on WhatsApp.`, hinglish: (v) => `${v.boss}, ${v.who} ko WhatsApp video call laga rahi hoon.` },
  callingWa: { hi: (v) => `${v.boss}, ${v.who} को WhatsApp कॉल लगा रही हूँ।`, en: (v) => `${v.boss}, calling ${v.who} on WhatsApp.`, hinglish: (v) => `${v.boss}, ${v.who} ko WhatsApp call laga rahi hoon.` },
  calling: { hi: (v) => `${v.boss}, ${v.who} को कॉल लगा रही हूँ।`, en: (v) => `${v.boss}, calling ${v.who}.`, hinglish: (v) => `${v.boss}, ${v.who} ko call laga rahi hoon.` },
  opened: { hi: (v) => `${v.boss}, ${v.app} खोल दिया है।`, en: (v) => `${v.boss}, opened ${v.app}.`, hinglish: (v) => `${v.boss}, ${v.app} khol diya hai.` },
  waReady: { hi: (v) => `${v.boss}, ${v.who} के लिए WhatsApp मैसेज तैयार है — भेजने के लिए Confirm दबाइए।`, en: (v) => `${v.boss}, the WhatsApp message to ${v.who} is ready — tap Confirm to send.`, hinglish: (v) => `${v.boss}, ${v.who} ke liye WhatsApp message ready hai — bhejne ke liye Confirm dabaiye.` },
  replyReady: { hi: (v) => `${v.boss}, ${v.who} के लिए रिप्लाई तैयार है — Send दबाइए।`, en: (v) => `${v.boss}, the reply to ${v.who} is ready — tap Send.`, hinglish: (v) => `${v.boss}, ${v.who} ke liye reply ready hai — Send dabaiye.` },
  quiet: { hi: () => 'ठीक है बॉस, चुप हूँ।', en: () => 'Okay, going quiet.', hinglish: () => 'Theek hai boss, chup hoon.' },
  time: { hi: (v) => `${v.boss}, अभी ${v.time} बजे हैं।`, en: (v) => `${v.boss}, it's ${v.time}.`, hinglish: (v) => `${v.boss}, abhi ${v.time} baje hain.` },
  askTask: { hi: (v) => `${v.boss}, बताइए क्या करना है?`, en: (v) => `${v.boss}, what do you want me to do?`, hinglish: (v) => `${v.boss}, batao kya karna hai?` },
} satisfies Record<string, Phrase>;

export type PhraseKey = keyof typeof PHRASES;

export function say(lang: Lang | undefined, key: PhraseKey, vars: Vars = {}): string {
  const p: Phrase = PHRASES[key];
  return (p[lang ?? 'hi'] ?? p.hi)(vars);
}
