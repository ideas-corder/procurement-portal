// tender.seal.ts — sealed bidding for open tenders.
//
// Until an open tender's deadline passes, NOBODY on the buying side may see a
// bid's price or commercial terms, nor WHO bid: not procurement, not CS, not an
// admin. They may see how many bidders joined and bid, under stand-in names
// ("Bidder 7F3A"), nothing more (names hidden too since audit B6, 2026-11-26).
// When the deadline passes (or the tender is closed) the bids open for everyone
// at once.
//
// This stops the classic leak: a buyer reads vendor A's price and tips off
// vendor B, who still has time to revise and undercut it. Vendors can revise
// until the deadline, so the leak would be real.
//
// The rule is applied on the SERVER, to every payload that carries bid money,
// with maskBids(). The UI only renders what it is sent.
//
// Invited RFQs are untouched: their quotes stay visible as before.

import { createHash } from 'node:crypto';

/** SQL: this RFQ row (alias `rf`) is an open tender still before its deadline. */
export const SEALED_RFQ_SQL = `(rf.sourcing_mode = 'open_tender' AND rf.state = 'Open' AND rf.deadline_at > now())`;

/** The same rule over an RFQ row already read (needs sourcing_mode, state, deadline_at). */
export function isSealed(rfq: { sourcing_mode?: string | null; state?: string | null; deadline_at?: string | Date | null } | null | undefined): boolean {
  if (!rfq || rfq.sourcing_mode !== 'open_tender' || rfq.state !== 'Open' || !rfq.deadline_at) return false;
  return new Date(rfq.deadline_at as any).getTime() > Date.now();
}

/**
 * Every key that carries a bid's price or commercial terms, in any of the
 * shapes the sourcing payloads use (quotation rows, live quotes, version chains,
 * per-line prices, rfq-list rollups).
 */
const SEALED_KEYS = new Set<string>([
  'total', 'total_amount', 'totalAmount', 'normalized_total_pkr', 'fx_rate',
  'unit_price', 'unitPrice', 'line_total', 'lineTotal', 'amount',
  'lowest_bid', 'lowestBid',
  'lead_time_days', 'leadTimeDays', 'warranty_months', 'warrantyMonths',
  'line_warranty_min', 'line_warranty_max',
  'validity_days', 'valid_until', 'valid_until_days', 'validUntil',
  'payment_terms', 'paymentTerms', 'notes', 'remarks',
  'tax_breakdown', 'taxes_included',
]);

/**
 * Who a bidder is, and anything that would let a reader work it out (audit B6,
 * decided 2026-11-26: names stay hidden until the deadline too). While sealed
 * the buying side sees HOW MANY bids there are, not whose.
 */
const VENDOR_ID_KEYS = new Set<string>(['vendor_id', 'vendorId']);
const VENDOR_NAME_KEYS = new Set<string>(['vendor_name', 'vendorName', 'legal_name', 'legalName']);
const IDENTITY_KEYS = new Set<string>([
  'vendor_code', 'vendorCode', 'vendor_state', 'vendorState',
  'invitation_id', 'invitationId', 'token_prefix',
  'submitted_at', 'submittedAt', 'received_at', 'receivedAt',
  'joined_at', 'joinedAt', 'invited_at', 'invitedAt', 'issued_at', 'issuedAt',
  'declined_reason', 'pending_approval', 'on_approved_roster', 'is_new_vendor',
  'email', 'contact_email', 'to_email',
]);

/**
 * A stable stand-in for a bidder on one tender: "Bidder 7F3A", id
 * "sealed-7f3a91". Derived from (tender, vendor) with a server key, so the same
 * bidder has the same label in every payload and every request (the sourcing
 * page joins roster and quotes by vendor id), it is different on every tender,
 * and neither the name nor the order of submission can be read from it.
 */
export function bidderAlias(scope: string, vendorId: string): { id: string; name: string } {
  const key = process.env.SEAL_ALIAS_KEY || process.env.API_JWT_SECRET || 'sealed-bidder-alias';
  const h = createHash('sha256').update(`${key}|${scope}|${vendorId}`).digest('hex').slice(0, 6);
  return { id: `sealed-${h}`, name: `Bidder ${h.slice(0, 4).toUpperCase()}` };
}

/**
 * Deep copy of `x` with every bid price / term set to null, every
 * `attachments` list emptied (the vendor's own document shows the prices), and
 * every bidder identity replaced by its alias (bidderAlias) or removed. Lists
 * of bidders are re-ordered by alias so their order (by submission time, by
 * name) gives nothing away. `scope` is the tender's id.
 */
export function maskBids<T>(x: T, scope = ''): T {
  if (Array.isArray(x)) {
    const masked = x.map((v) => maskBids(v, scope));
    const aliasOf = (v: any) => (v && typeof v === 'object' ? v.vendor_id ?? v.vendorId : undefined);
    if (masked.length > 1 && masked.every((v) => typeof aliasOf(v) === 'string')) {
      masked.sort((a: any, b: any) => String(aliasOf(a)).localeCompare(String(aliasOf(b))));
    }
    return masked as any;
  }
  if (x === null || typeof x !== 'object' || x instanceof Date) return x;
  const src = x as any;
  const vid = src.vendor_id ?? src.vendorId;
  const alias = typeof vid === 'string' && !vid.startsWith('sealed-') ? bidderAlias(scope, vid) : null;
  const out: any = {};
  for (const [k, v] of Object.entries(src)) {
    if (SEALED_KEYS.has(k)) out[k] = null;
    else if (k === 'attachments') out[k] = [];
    else if (VENDOR_ID_KEYS.has(k)) out[k] = alias ? alias.id : v;
    else if (VENDOR_NAME_KEYS.has(k)) out[k] = alias ? alias.name : 'Sealed bidder';
    else if (IDENTITY_KEYS.has(k)) out[k] = null;
    else out[k] = maskBids(v, scope);
  }
  out.sealed = true;
  return out;
}

/** The note the UI shows in place of the prices. */
export function sealedNote(deadline: string | Date | null | undefined): string {
  const when = deadline ? new Date(deadline as any).toISOString() : 'the deadline';
  return `Sealed tender: bid prices and terms stay hidden from everyone until ${when}.`;
}
