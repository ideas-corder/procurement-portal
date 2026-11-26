import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { roleAllowed } from '@procurement/roles';
import { DbService } from '../db/db.service';
import { TendersService } from '../tenders/tenders.service';
import { scoreCs } from '../sourcing/cs.scoring';
import { SEALED_RFQ_SQL } from '../sourcing/tender.seal';
import { chatJson, modelStatus } from './llm';
import {
  type Lang, type Parsed, detectLanguage, isStatusQuestion, mergeParsed, PARSE_SCHEMA, PARSE_SYSTEM, rulesParse,
} from './intent';

/**
 * The procurement tender assistant.
 *
 * DESIGN RULE: the local model only READS the question (assistant/llm.ts).
 * Every tender, supplier name and amount in an answer comes from the database
 * through TendersService — the same read model the Tender Management screens
 * use — so sealed bids stay sealed (prices are null before the deadline) and
 * role checks apply. The answer text is written here from templates in the
 * user's language (English or Roman Urdu), never by the model, so a figure can
 * never be invented.
 *
 * Read-only: nothing here writes.
 */

type User = { id: string; role: string; costCenterIds: string[] };
type Overview = Awaited<ReturnType<TendersService['overview']>>;
type T = Overview['tenders'][number];

export type AssistantReply = {
  answer: string;
  language: Lang;
  intent: Parsed['intent'];
  engine: 'model' | 'rules';
  suggestions: string[];
  /** Tenders the answer is about, so the widget can link to them. */
  links: Array<{ label: string; href: string }>;
};

const CS_WEIGHTS = { commercial: 0.6, technical: 0.3, warranty: 0.1 };
const pkr = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : `PKR ${Math.round(Number(n)).toLocaleString('en-PK')}`;
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const left = (iso: string) => {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return null;
  const h = Math.floor(ms / 3600e3), d = Math.floor(h / 24);
  return d > 0 ? `${d}d ${h % 24}h` : `${h}h ${Math.floor((ms % 3600e3) / 60e3)}m`;
};

// Suggestions are part of the interface, which is English. Only answers follow
// the question's language.
const SUGGESTIONS = ['Which tenders are open?', 'Which tenders close this week?', 'Which tenders are waiting for approval?', 'Give me a summary'];

@Injectable()
export class AssistantService {
  private readonly log = new Logger('Assistant');

  constructor(
    private readonly db: DbService,
    private readonly tenders: TendersService,
  ) {}

  async status() {
    return modelStatus();
  }

  async ask(user: User, message: string): Promise<AssistantReply> {
    if (!roleAllowed(user.role, 'procurement,cs')) {
      throw new ForbiddenException('The tender assistant is for Procurement and CS.');
    }
    const q = String(message ?? '').trim().slice(0, 500);
    const lang = detectLanguage(q);
    const rules = rulesParse(q);

    // The model reads the question; the rules are the fallback and own the RFQ number.
    let parsed = rules;
    let engine: AssistantReply['engine'] = 'rules';
    try {
      const m = await chatJson<Partial<Parsed>>(PARSE_SYSTEM, q, PARSE_SCHEMA);
      parsed = mergeParsed(m, rules);
      engine = 'model';
    } catch (e: any) {
      this.log.warn(`local model unavailable, using keyword rules: ${e?.message ?? e}`);
    }

    if (isStatusQuestion(q)) parsed = { ...parsed, intent: 'summary' };

    const ov = await this.tenders.overview(user);
    const ur = lang === 'ur';
    const reply = (answer: string, links: AssistantReply['links'] = [], suggestions = SUGGESTIONS): AssistantReply =>
      ({ answer, language: lang, intent: parsed.intent, engine, suggestions, links });
    const link = (t: T) => ({ label: `${t.rfqNumber} · ${t.title}`, href: `/tenders/${t.id}` });

    switch (parsed.intent) {
      case 'open_tenders': {
        const open = ov.tenders.filter(t => t.accepting);
        if (!open.length) return reply(ur ? 'Is waqt koi tender khula nahi hai.' : 'There are no open tenders right now.');
        const top = [...open].sort((a, b) => +new Date(a.deadlineAt) - +new Date(b.deadlineAt)).slice(0, 6);
        const lines = top.map(t => `• **${t.rfqNumber}** ${t.title} — ${t.bids} ${ur ? 'bids' : t.bids === 1 ? 'bid' : 'bids'}, ${ur ? 'band' : 'closes'} ${when(t.deadlineAt)}`);
        return reply(
          (ur ? `**${open.length}** tender khule hain. Jaldi band hone wale:\n` : `**${open.length}** tenders are open. Closing first:\n`) + lines.join('\n'),
          top.map(link),
        );
      }

      case 'closing_soon': {
        const days = parsed.days ?? 3;
        const until = Date.now() + days * 86400e3;
        const soon = ov.tenders.filter(t => t.accepting && +new Date(t.deadlineAt) <= until)
          .sort((a, b) => +new Date(a.deadlineAt) - +new Date(b.deadlineAt));
        if (!soon.length) {
          return reply(ur ? `Agle ${days} din mein koi tender band nahi ho raha.` : `No tender closes in the next ${days} day${days === 1 ? '' : 's'}.`);
        }
        const lines = soon.slice(0, 8).map(t => `• **${t.rfqNumber}** ${t.title} — ${when(t.deadlineAt)} (${left(t.deadlineAt)} ${ur ? 'baqi' : 'left'}), ${t.bids} ${ur ? 'bids' : t.bids === 1 ? 'bid' : 'bids'}`);
        return reply(
          (ur ? `Agle ${days} din mein **${soon.length}** tender band honge:\n` : `**${soon.length}** tender${soon.length === 1 ? '' : 's'} close in the next ${days} day${days === 1 ? '' : 's'}:\n`) + lines.join('\n'),
          soon.slice(0, 8).map(link),
        );
      }

      case 'tender_bids':
      case 'cheapest_bid':
      case 'best_value': {
        const found = this.findTender(ov, parsed, q);
        if (found.kind === 'none') {
          return reply(ur
            ? 'Kaunsa tender? RFQ number likhein (jaise RFQ-2026-200110) ya tender ka naam.'
            : 'Which tender? Type its RFQ number (e.g. RFQ-2026-200110) or its name.');
        }
        if (found.kind === 'many') {
          return reply(
            (ur ? 'Yeh tender milte hain, kaunsa?\n' : 'These tenders match — which one?\n') +
            found.list.slice(0, 5).map(t => `• **${t.rfqNumber}** ${t.title}`).join('\n'),
            found.list.slice(0, 5).map(link),
          );
        }
        const t = found.t;
        const d = await this.tenders.detail(t.id, user);
        const bids = d.bids.filter(b => b.submitted);
        if (!bids.length) {
          return reply(ur ? `**${t.rfqNumber}** (${t.title}) par abhi koi bid nahi aayi.` : `**${t.rfqNumber}** (${t.title}) has no bids yet.`, [link(t)]);
        }
        if (d.tender.sealed) {
          return reply(ur
            ? `**${t.rfqNumber}** par **${bids.length}** bids aayi hain, lekin yeh **sealed** hain. Rates deadline (${when(t.deadlineAt)}) ke baad khulenge.`
            : `**${t.rfqNumber}** has **${bids.length}** bid${bids.length === 1 ? '' : 's'}, but they are **sealed**. Prices open after the deadline (${when(t.deadlineAt)}).`, [link(t)]);
        }
        const priced = bids.filter(b => b.total !== null).sort((a, b) => (a.total as number) - (b.total as number));
        const budget = (n: number) =>
          t.budgetMax !== null && n > t.budgetMax ? (ur ? ' (budget se zyada)' : ' (over budget)')
            : t.budgetMin !== null && n < t.budgetMin ? (ur ? ' (budget se kam)' : ' (below budget)') : '';

        if (parsed.intent === 'cheapest_bid') {
          const c = priced[0];
          const next = priced[1];
          let a = ur
            ? `**${t.rfqNumber}** par sab se sasti bid **${c.vendorName}** ki hai: **${pkr(c.total)}**${budget(c.total as number)}.`
            : `The lowest bid on **${t.rfqNumber}** is from **${c.vendorName}**: **${pkr(c.total)}**${budget(c.total as number)}.`;
          if (next) {
            a += ur
              ? ` Doosre number par **${next.vendorName}** (${pkr(next.total)}), farq ${pkr((next.total as number) - (c.total as number))}.`
              : ` Next is **${next.vendorName}** (${pkr(next.total)}), ${pkr((next.total as number) - (c.total as number))} more.`;
          }
          return reply(a, [link(t)]);
        }

        if (parsed.intent === 'best_value') {
          const scored = scoreCs(priced.map(b => ({
            vendor_id: b.vendorId, vendor_name: b.vendorName, vendor_code: b.vendorCode,
            total_amount: b.total as number, lead_time_days: b.leadTimeDays, warranty_months: b.warrantyMonths,
            quotation_id: b.vendorId, version: 1,
          })), CS_WEIGHTS).sort((a, b) => a.rank - b.rank);
          const best = scored[0];
          const lines = scored.slice(0, 4).map(s =>
            `• ${s.rank}. **${s.vendor_name}** — ${pkr(s.total_amount)}, ${s.lead_time_days ?? '—'} ${ur ? 'din delivery' : 'days delivery'}, ${s.warranty_months ?? '—'} ${ur ? 'mahine warranty' : 'months warranty'} — score ${Math.round(s.weighted_score)}`);
          const head = ur
            ? `**${t.rfqNumber}** par best value bid **${best.vendor_name}** ki hai (score ${Math.round(best.weighted_score)}/100). Hisaab: rate 60%, delivery 30%, warranty 10% (CS wala formula).\n`
            : `Best value on **${t.rfqNumber}** is **${best.vendor_name}** (score ${Math.round(best.weighted_score)}/100), weighing price 60%, delivery 30%, warranty 10% (the CS formula).\n`;
          return reply(head + lines.join('\n') + (ur ? '\nSupplier aap tender ke page par approve karte hain.' : '\nYou approve the supplier on the tender page.'), [link(t)]);
        }

        const lines = priced.map((b, i) =>
          `• ${i + 1}. **${b.vendorName}** — ${pkr(b.total)}${budget(b.total as number)}, ${b.leadTimeDays ?? '—'} ${ur ? 'din' : 'days'}, ${b.warrantyMonths ?? '—'} ${ur ? 'mahine warranty' : 'months warranty'}`);
        return reply(
          (ur ? `**${t.rfqNumber}** (${t.title}) par **${bids.length}** bids, sasti se mehngi:\n` : `**${t.rfqNumber}** (${t.title}) has **${bids.length}** bid${bids.length === 1 ? '' : 's'}, lowest first:\n`) + lines.join('\n'),
          [link(t)],
        );
      }

      case 'pending': {
        // Tenders whose bidding has closed and still need a supplier approved.
        const waiting = ov.tenders.filter(t => !t.accepting && !t.awardedTo && t.status !== 'Awarded');
        const lines = waiting.slice(0, 6).map(t => `• **${t.rfqNumber}** ${t.title} — ${t.bids} ${ur ? 'bids' : `bid${t.bids === 1 ? '' : 's'}`}`);
        return reply(
          (ur
            ? `**${waiting.length}** tender band ho chuke hain aur supplier approve hona baqi hai.`
            : `**${waiting.length}** tender${waiting.length === 1 ? ' has' : 's have'} closed and ${waiting.length === 1 ? 'is' : 'are'} waiting for a supplier to be approved.`)
          + (lines.length ? '\n' + lines.join('\n') : ''),
          waiting.length ? [{ label: 'Open closed tenders', href: '/tenders?view=closed' }] : [],
        );
      }

      case 'supplier': {
        const name = parsed.supplier;
        if (!name) return reply(ur ? 'Kis supplier ka? Naam ya vendor code likhein.' : 'Which supplier? Type its name or vendor code.');
        const r = await this.db.query<any>(
          // Only tenders whose bids are open (deadline passed / closed) count:
          // counting a still-sealed tender would let "how many bids has X
          // placed?", asked before and after, reveal who bid (audit B6). The
          // filter is inside the join so a supplier whose only bids are sealed
          // still appears, with 0, rather than vanishing (which would tell too).
          `SELECT v.vendor_code, v.legal_name,
                  count(DISTINCT b.rfq_id)::int AS bids,
                  count(DISTINCT b.rfq_id) FILTER (WHERE b.state = 'Awarded'
                     OR EXISTS (SELECT 1 FROM proc.comparative_statements cs
                                  JOIN proc.cs_line_awards a ON a.cs_id = cs.id AND a.superseded_at IS NULL
                                 WHERE cs.pr_id = b.pr_id AND a.vendor_id = v.id))::int AS won
             FROM core.vendors v
             LEFT JOIN (
               SELECT q.rfq_id, q.vendor_id, q.state, rf.pr_id
                 FROM proc.quotations q
                 JOIN proc.rfq rf ON rf.id = q.rfq_id
                WHERE rf.sourcing_mode = 'open_tender'
                  AND q.state IN ('Submitted','Awarded','Rejected')
                  AND NOT ${SEALED_RFQ_SQL}
             ) b ON b.vendor_id = v.id
            WHERE (v.legal_name ILIKE $1 OR v.vendor_code ILIKE $2)
            GROUP BY v.vendor_code, v.legal_name
            -- An exact name or code first, then the busiest matches.
            ORDER BY (lower(v.legal_name) = lower($3) OR lower(v.vendor_code) = lower($3)) DESC, bids DESC
            LIMIT 3`,
          [`%${name}%`, name, name], { userId: user.id, role: user.role, costCenterIds: user.costCenterIds, bypassRls: true },
        );
        if (!r.rows.length) return reply(ur ? `"${name}" naam ka koi supplier nahi mila.` : `No supplier matches "${name}".`);
        const lines = r.rows.map((x: any) => ur
          ? `• **${x.legal_name}** (${x.vendor_code}): ${x.bids} tenders par bid, ${x.won} jeete`
          : `• **${x.legal_name}** (${x.vendor_code}): bid on ${x.bids} tender${Number(x.bids) === 1 ? '' : 's'}, won ${x.won}`);
        return reply(lines.join('\n'));
      }

      case 'summary': {
        const open = ov.tenders.filter(t => t.accepting);
        const closed = ov.tenders.filter(t => !t.accepting && !t.awardedTo && t.status !== 'Awarded');
        const awarded = ov.tenders.filter(t => !t.accepting && (t.awardedTo || t.status === 'Awarded'));
        const bidsOpen = open.reduce((s, t) => s + t.bids, 0);
        return reply(ur
          ? `Tender ka khulasa:\n• Khule: **${open.length}** (${bidsOpen} bids aa chuki hain, sealed)\n• Band, supplier approve hona baqi: **${closed.length}**\n• Approved: **${awarded.length}**`
          : `Tender summary:\n• Open: **${open.length}** (${bidsOpen} bids in, sealed)\n• Closed, waiting for approval: **${closed.length}**\n• Approved: **${awarded.length}**`,
          [{ label: 'Open Tenders', href: '/tenders' }]);
      }

      default:
        return reply(ur
          ? 'Main tenders aur bids ke baare mein bata sakta hoon: khule tender, jaldi band hone wale, kisi tender ki bids, sab se sasti ya best bid, approval ke intezar wale tender, aur kisi supplier ka record. Misaal: "RFQ-2026-200110 mein sabse sasti bid kis ki hai?"'
          : 'I can tell you about tenders and bids: open tenders, ones closing soon, the bids on a tender, the cheapest or best bid, tenders waiting for approval, and a supplier\'s record. For example: "Who has the lowest bid on RFQ-2026-200110?"');
    }
  }

  /** Resolve the tender a question is about: RFQ number first, then words in the title. */
  private findTender(ov: Overview, p: Parsed, q: string):
    { kind: 'one'; t: T } | { kind: 'many'; list: T[] } | { kind: 'none' } {
    if (p.rfq) {
      const t = ov.tenders.find(x => x.rfqNumber === p.rfq);
      return t ? { kind: 'one', t } : { kind: 'none' };
    }
    const words = (p.search ?? q).toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
    const stop = new Set(['the', 'bid', 'bids', 'tender', 'tenders', 'which', 'who', 'lowest', 'cheapest', 'best', 'value',
      'sabse', 'sasti', 'sasta', 'kis', 'hai', 'kaun', 'wala', 'wali', 'ki', 'batao', 'mein', 'mai', 'par', 'for', 'what', 'show']);
    const keys = words.filter(w => !stop.has(w));
    if (!keys.length) return { kind: 'none' };
    const hits = ov.tenders
      .map(t => ({ t, n: keys.filter(k => `${t.title} ${t.notes ?? ''}`.toLowerCase().includes(k)).length }))
      .filter(x => x.n > 0)
      .sort((a, b) => b.n - a.n || Number(b.t.accepting) - Number(a.t.accepting));
    if (!hits.length) return { kind: 'none' };
    const top = hits.filter(h => h.n === hits[0].n).map(h => h.t);
    return top.length === 1 ? { kind: 'one', t: top[0] } : { kind: 'many', list: top };
  }
}
