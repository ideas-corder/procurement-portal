// intent.ts — reading a question: language, tender reference, and what is asked.
//
// Pure functions, so they are unit-testable without a model. The keyword rules
// here are the FALLBACK when the local model is down or unsure, and they also
// override the model on the one thing a regex does perfectly: an RFQ number
// typed in the question.

export type Lang = 'en' | 'ur';

export const INTENTS = [
  'open_tenders',    // which tenders are open (optionally by category)
  'closing_soon',    // which tenders close in the next N days
  'tender_bids',     // the bids on one tender
  'cheapest_bid',    // lowest bid on one tender
  'best_value',      // best overall bid on one tender (CS scoring)
  'pending',         // closed tenders waiting for a supplier to be approved
  'supplier',        // one supplier's tender history
  'summary',         // overall numbers
  'help',            // greetings, "what can you do", anything else
] as const;
export type Intent = typeof INTENTS[number];

export type Parsed = {
  intent: Intent;
  rfq: string | null;          // RFQ-2026-200110
  search: string | null;       // words naming a tender, e.g. "laptop"
  supplier: string | null;     // supplier name or code
  days: number | null;         // horizon for closing_soon
};

/** Roman Urdu words that rarely appear in English questions. */
const UR_WORDS = new Set([
  'hai', 'hain', 'kya', 'kia', 'kaun', 'kon', 'kaunsa', 'konsa', 'kaunse', 'konse', 'sabse', 'sab', 'se',
  'batao', 'bata', 'bataen', 'bataye', 'dikhao', 'ki', 'ka', 'ke', 'mein', 'mai', 'kitni', 'kitne',
  'kitna', 'kab', 'wala', 'wali', 'wale', 'karo', 'kar', 'hoga', 'hogi', 'aaj', 'kal', 'abhi', 'sasti',
  'sasta', 'saste', 'behtar', 'acha', 'achi', 'tak', 'koi', 'band', 'hon', 'ho', 'raha', 'rahe',
  'rahi', 'jeeta', 'jeeti', 'mujhe', 'mujhy', 'mujy', 'humein', 'kis', 'kisne', 'kisi', 'aur',
  'ya', 'nahi', 'nhi', 'nh', 'liye', 'liya', 'diya', 'di', 'gayi', 'gaya', 'hua', 'hui', 'khule', 'khula',
  'ne', 'jeete', 'jeet', 'jeeto', 'uski', 'uska', 'unki', 'unka', 'jo', 'boliyan', 'boli', 'khatam', 'agle',
  'haal', 'hafte', 'honge', 'hogi', 'konsi', 'kaunsi',
]);

export function detectLanguage(text: string): Lang {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  const ur = words.filter(w => UR_WORDS.has(w)).length;
  // Two Roman Urdu marker words, or one in a short question, is Roman Urdu.
  return ur >= 2 || (ur === 1 && words.length <= 4) ? 'ur' : 'en';
}

export function extractRfq(text: string): string | null {
  const m = text.toUpperCase().match(/RFQ[-\s]?(\d{4})[-\s]?(\d{6})/);
  if (m) return `RFQ-${m[1]}-${m[2]}`;
  // A bare 6-digit number ("200110") is taken as the RFQ suffix of this year.
  const bare = text.match(/\b(2\d{5})\b/);
  return bare ? `RFQ-${new Date().getFullYear()}-${bare[1]}` : null;
}

const has = (t: string, re: RegExp) => re.test(t);

/** The keyword reading. Good enough on its own for the common questions. */
export function rulesParse(text: string): Parsed {
  const t = ` ${text.toLowerCase()} `;
  const rfq = extractRfq(text);
  const daysM = t.match(/(\d+)\s*(din|days?|day)/);
  let days: number | null = daysM ? Number(daysM[1]) : null;
  if (/\b(today|aaj)\b/.test(t)) days = days ?? 1;
  if (/\b(tomorrow|kal)\b/.test(t)) days = days ?? 2;
  if (/\b(this week|is hafte|hafta|week)\b/.test(t)) days = days ?? 7;

  const supM = text.match(/(?:supplier|vendor)\s+([A-Za-z0-9][\w .&-]{1,40}?)(?:\s+(?:ki|ka|ke|ne|has|history|kitni|kitne|ka record)\b|[?.!]|$)/i);
  const supplier = supM ? supM[1].trim() : null;

  let intent: Intent = 'help';
  if (has(t, /haal|summary|overview|status report/)) intent = 'summary';
  else if (has(t, /cheap|lowest|lowest price|kam se kam|sasti|sasta|saste|minimum/)) intent = 'cheapest_bid';
  else if (has(t, /best|recommend|value|behtar|sab se acha|sabse acha|achi bid|winner|kaun jeet/)) intent = 'best_value';
  else if (supplier) intent = 'supplier';
  else if (has(t, /clos|deadline|band ho|khatam|expire|due/)) intent = 'closing_soon';
  else if (has(t, /pending|publish|ready to|approval|request|intezar|baqi|baaki/)) intent = 'pending';
  else if (rfq || has(t, /\bbids?\b|offers?|quotes?|boli/)) intent = 'tender_bids';
  else if (has(t, /summary|overview|status|haal|total|kitne tender|how many|kul/)) intent = 'summary';
  else if (has(t, /tender|open|khule|khula|list|show|dikhao/)) intent = 'open_tenders';

  return { intent, rfq, search: null, supplier, days };
}

/** The JSON schema the local model must fill. */
export const PARSE_SCHEMA = {
  type: 'object',
  properties: {
    intent: { type: 'string', enum: [...INTENTS] },
    rfq: { type: ['string', 'null'] },
    search: { type: ['string', 'null'] },
    supplier: { type: ['string', 'null'] },
    days: { type: ['integer', 'null'] },
  },
  required: ['intent', 'rfq', 'search', 'supplier', 'days'],
};

export const PARSE_SYSTEM = `You read questions from a procurement team about TENDERS and BIDS and turn each question into JSON.
Questions may be in English or Roman Urdu (Urdu written in English letters). Do not answer the question; only classify it.

intent, one of:
- open_tenders: list open tenders ("which tenders are open", "khule tender dikhao")
- closing_soon: tenders whose bidding closes soon ("kaunse tender kal band honge", "closing this week")
- tender_bids: the bids on one tender ("RFQ-2026-200110 ki bids", "laptop tender ki boliyan")
- cheapest_bid: lowest price on one tender ("sabse sasti bid", "lowest bid on the chair tender")
- best_value: best overall bid on one tender, price + delivery + warranty ("best bid kaun si hai", "who should win")
- pending: closed tenders still waiting for a supplier to be approved ("kitne tender approval ke intezar mein hain")
- supplier: one supplier's history ("supplier Acme ki kitni bids", "how many tenders did BoxCo win")
- summary: overall numbers or status ("total kitne tender hain", "give me a summary", "aaj ka haal batao", "tenders ka status")
- help: greetings or anything else

rfq: the RFQ number if written, like RFQ-2026-200110, else null.
search: words that name a tender when there is no RFQ number (e.g. "laptop", "office chairs"), else null.
supplier: the supplier name or code if asked about one, else null.
days: number of days for closing_soon (today=1, tomorrow=2, this week=7), else null.`;

/** "aaj ka haal batao", "status", "overview": unmistakably a summary, whatever else the words suggest. */
export function isStatusQuestion(text: string): boolean {
  return /haal|summary|overview|status|khulasa/i.test(text);
}

/** Merge the model's reading with the rules: trust regexes for the RFQ number. */
export function mergeParsed(model: Partial<Parsed> | null, rules: Parsed): Parsed {
  if (!model || !INTENTS.includes(model.intent as Intent)) return rules;
  const intent = (model.intent === 'help' && rules.intent !== 'help') ? rules.intent : (model.intent as Intent);
  const clean = (v: any) => (typeof v === 'string' && v.trim() && v.trim().toLowerCase() !== 'null' ? v.trim() : null);
  const modelRfq = clean(model.rfq);
  return {
    intent,
    rfq: rules.rfq ?? (modelRfq ? extractRfq(modelRfq) : null),
    search: clean(model.search),
    // A name typed after "supplier" is taken verbatim; the model may drop words or digits.
    supplier: rules.supplier ?? clean(model.supplier),
    days: Number.isFinite(Number(model.days)) && Number(model.days) > 0 ? Number(model.days) : rules.days,
  };
}
