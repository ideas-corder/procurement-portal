import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException,
} from '@nestjs/common';
import { roleAllowed } from '@procurement/roles';
import { DbService } from '../db/db.service';
import { pgArray } from '../db/pg-array';
import { AttachmentsService } from '../attachments/attachments.service';
import { isSealed, maskBids } from '../sourcing/tender.seal';
import { auctionSettingsFrom } from './auction';

/**
 * Tenders: a separate, simple flow.
 *
 *   procurement creates a tender and publishes it (create)  ->  it is live
 *   suppliers bid; prices are sealed until the deadline
 *   after the deadline procurement approves ONE supplier (approve)  ->  done
 *
 * A tender is a proc.rfq row with sourcing_mode = 'open_tender' and no PR
 * (migration 080). Tenders posted earlier from a PR still show here and keep
 * their CS route. Also here: the public listing (no login), a supplier's view
 * of one tender, and tender documents.
 */

const MANAGE_ROLES = 'procurement,cs';

/** The shared tender columns, read the same way for every audience. */
const TENDER_SELECT = `
  SELECT rf.id, rf.rfq_number, rf.title, rf.tender_notes, rf.state, rf.currency,
         rf.deadline_at, rf.issued_at, rf.budget_min, rf.budget_max, rf.security_deposit,
         rf.sourcing_mode, rf.pr_id,
         rf.awarded_vendor_id, rf.awarded_at, rf.award_note,
         rf.bidding_mode, rf.auction_extend_window_minutes, rf.auction_extend_by_minutes,
         rf.auction_extend_max, rf.auction_extend_count, rf.auction_min_decrement_pct, rf.initial_deadline_at,
         (SELECT legal_name FROM core.vendors WHERE id = rf.awarded_vendor_id) AS approved_vendor,
         (rf.state = 'Open' AND rf.deadline_at > now()) AS accepting,
         pr.pr_number, pr.status AS pr_status, pr.title AS pr_title, pr.estimated_amount,
         d.name AS department,
         -- A line's category is its own (direct tenders) or its PR line's.
         (SELECT array_agg(DISTINCT COALESCE(rl.category, pl.category) ORDER BY COALESCE(rl.category, pl.category))
            FROM proc.rfq_lines rl LEFT JOIN proc.pr_lines pl ON pl.id = rl.pr_line_id
           WHERE rl.rfq_id = rf.id AND COALESCE(rl.category, pl.category) IS NOT NULL) AS categories,
         -- Same order as \`categories\` (by code), so the two arrays pair up.
         (SELECT array_agg(x.name ORDER BY x.code) FROM (
            SELECT DISTINCT c.code, c.name
              FROM proc.rfq_lines rl LEFT JOIN proc.pr_lines pl ON pl.id = rl.pr_line_id
              JOIN core.categories c ON c.code = COALESCE(rl.category, pl.category)
             WHERE rl.rfq_id = rf.id) x) AS category_names,
         COALESCE((SELECT jsonb_agg(jsonb_build_object(
                     'line_no', rl.line_no, 'description', rl.description,
                     'quantity', rl.quantity, 'uom', rl.uom, 'category', COALESCE(rl.category, pl.category))
                   ORDER BY rl.line_no)
                     FROM proc.rfq_lines rl LEFT JOIN proc.pr_lines pl ON pl.id = rl.pr_line_id
                    WHERE rl.rfq_id = rf.id), '[]'::jsonb) AS lines,
         COALESCE((SELECT jsonb_agg(jsonb_build_object(
                     'id', a.id, 'name', a.name, 'size', a.size_bytes, 'kind', a.kind)
                   ORDER BY dd.created_at)
                     FROM proc.rfq_documents dd
                     JOIN core.attachment_registry a ON a.id = dd.attachment_id
                    WHERE dd.rfq_id = rf.id AND a.status <> 'VOID'), '[]'::jsonb) AS documents,
         (SELECT count(*)::int FROM proc.rfq_invitations i WHERE i.rfq_id = rf.id) AS bidders_joined,
         (SELECT count(DISTINCT q.vendor_id)::int FROM proc.quotations q
           WHERE q.rfq_id = rf.id AND q.state IN ('Submitted','Awarded','Rejected')) AS bids
    FROM proc.rfq rf
    LEFT JOIN proc.purchase_requisitions pr ON pr.id = rf.pr_id
    LEFT JOIN core.departments d ON d.id = pr.department_id
   WHERE rf.sourcing_mode = 'open_tender' AND rf.state <> 'Cancelled'`;

const json = (v: any) => {
  if (v === null || v === undefined) return [];
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return []; }
};
const num = (v: any) => (v === null || v === undefined || v === '' ? null : Number(v));
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

/** One tender, shaped once for every screen. */
function shapeTender(r: any) {
  const accepting = r.accepting === true;
  return {
    id: r.id,
    rfqNumber: r.rfq_number,
    title: r.title || r.pr_title || r.rfq_number,
    notes: r.tender_notes ?? null,
    state: r.state,
    // The word every tender screen shows.
    status: accepting ? 'Open' : r.state === 'Awarded' ? 'Awarded' : 'Closed',
    accepting,
    currency: r.currency || 'PKR',
    deadlineAt: r.deadline_at,
    postedAt: r.issued_at,
    budgetMin: num(r.budget_min),
    budgetMax: num(r.budget_max),
    securityDeposit: num(r.security_deposit),
    categories: pgArray(r.categories),
    categoryNames: pgArray(r.category_names),
    department: r.department ?? null,
    lines: json(r.lines).map((l: any) => ({
      lineNo: Number(l.line_no), description: l.description, quantity: num(l.quantity), uom: l.uom, category: l.category ?? null,
    })),
    documents: json(r.documents).map((d: any) => ({ id: d.id, name: d.name, size: num(d.size), kind: d.kind })),
    // Live auction (migration 082). Public: these are the published rules.
    biddingMode: (r.bidding_mode === 'auction' ? 'auction' : 'sealed') as 'sealed' | 'auction',
    // A bidder may offer part of a line (50 of 100) only on a sealed tender with no PR behind it.
    partialQty: r.bidding_mode !== 'auction' && !r.pr_id,
    auction: r.bidding_mode === 'auction' ? {
      windowMinutes: num(r.auction_extend_window_minutes),
      extendByMinutes: num(r.auction_extend_by_minutes),
      maxExtensions: num(r.auction_extend_max),
      extensionsUsed: num(r.auction_extend_count) ?? 0,
      minDecrementPct: num(r.auction_min_decrement_pct),
      originalDeadlineAt: r.initial_deadline_at ?? null,
    } : null,
  };
}

@Injectable()
export class TendersService {
  constructor(
    private readonly db: DbService,
    private readonly attachments: AttachmentsService,
  ) {}

  // ── procurement: GET /tenders/overview ─────────────────────────────────────
  async overview(user: { id: string; role: string; costCenterIds: string[] }) {
    if (!roleAllowed(user.role, MANAGE_ROLES)) {
      throw new ForbiddenException('Tender management is for Procurement and CS.');
    }
    const ctx = { userId: user.id, role: user.role, costCenterIds: user.costCenterIds, bypassRls: true };
    const tenders = await this.db.query<any>(
        `SELECT t.*,
                -- The lowest bid is a price: NULL while sealed.
                CASE WHEN t.accepting THEN NULL ELSE
                  (SELECT min(q.total_amount) FROM proc.quotations q
                    WHERE q.rfq_id = t.id AND q.state IN ('Submitted','Awarded','Rejected')) END AS lowest_bid,
                (SELECT v.legal_name FROM proc.quotations q JOIN core.vendors v ON v.id = q.vendor_id
                  WHERE q.rfq_id = t.id AND q.state = 'Awarded' LIMIT 1) AS awarded_to,
                -- Every approved bidder (migration 083), oldest first.
                (SELECT string_agg(v.legal_name, ', ' ORDER BY a.approved_at)
                   FROM proc.rfq_approvals a JOIN core.vendors v ON v.id = a.vendor_id
                  WHERE a.rfq_id = t.id) AS direct_award_to,
                (SELECT v.legal_name FROM proc.comparative_statements cs
                   JOIN proc.cs_line_awards a ON a.cs_id = cs.id AND a.superseded_at IS NULL
                   JOIN core.vendors v ON v.id = a.vendor_id
                  WHERE cs.pr_id = t.pr_id ORDER BY cs.cs_round DESC LIMIT 1) AS line_award_to
           FROM (${TENDER_SELECT}) t
          ORDER BY t.accepting DESC, t.deadline_at DESC
          LIMIT 300`,
        [], ctx,
      );

    return {
      tenders: tenders.rows.map((r: any) => ({
        ...shapeTender(r),
        prId: r.pr_id,
        prNumber: r.pr_number,
        prStage: r.pr_status,
        estimatedAmount: num(r.estimated_amount),
        biddersJoined: Number(r.bidders_joined ?? 0),
        bids: Number(r.bids ?? 0),
        lowestBid: num(r.lowest_bid),
        awardedTo: r.direct_award_to ?? r.awarded_to ?? r.line_award_to ?? null,
        direct: !r.pr_id,
      })),
    };
  }

  // ── procurement: GET /tenders/:rfqId ───────────────────────────────────────
  async detail(rfqId: string, user: { id: string; role: string; costCenterIds: string[] }) {
    if (!roleAllowed(user.role, MANAGE_ROLES)) {
      throw new ForbiddenException('Tender management is for Procurement and CS.');
    }
    const ctx = { userId: user.id, role: user.role, costCenterIds: user.costCenterIds, bypassRls: true };
    const t = await this.db.query<any>(`${TENDER_SELECT} AND rf.id = $1::uuid`, [rfqId], ctx);
    if (t.rows.length === 0) throw new NotFoundException('tender not found');
    const row = t.rows[0];
    const sealed = isSealed({ sourcing_mode: 'open_tender', state: row.state, deadline_at: row.deadline_at });

    const bids = await this.db.query<any>(
      `SELECT v.id AS vendor_id, v.vendor_code, v.legal_name, i.invited_at AS joined_at,
              COALESCE(NULLIF(v.contact_email::text, ''),
                       (SELECT u.email::text FROM core.users u WHERE u.vendor_id = v.id AND u.active ORDER BY u.created_at LIMIT 1)) AS email,
              ap.approved_at, ap.note AS approval_note,
              q.id AS quotation_id, q.version, q.state, q.total_amount, q.currency,
              q.lead_time_days, q.warranty_months, q.payment_terms, q.notes, q.submitted_at,
              COALESCE((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name))
                          FROM proc.quotation_attachments qa
                          JOIN core.attachment_registry a ON a.id = qa.attachment_id
                         WHERE qa.quotation_id = q.id AND a.status <> 'VOID'), '[]'::jsonb) AS attachments,
              COALESCE((SELECT jsonb_agg(jsonb_build_object('lineNo', ql.rfq_line_no, 'unitPrice', ql.unit_price,
                                                            'offeredQty', ql.offered_qty, 'declined', ql.declined)
                                         ORDER BY ql.rfq_line_no)
                          FROM proc.quotation_lines ql WHERE ql.quotation_id = q.id), '[]'::jsonb) AS bid_lines
         FROM proc.rfq_invitations i
         JOIN core.vendors v ON v.id = i.vendor_id
         LEFT JOIN LATERAL (
           SELECT * FROM proc.quotations qq
            WHERE qq.rfq_id = i.rfq_id AND qq.vendor_id = i.vendor_id
              AND qq.state IN ('Submitted','Awarded','Rejected')
            ORDER BY qq.version DESC LIMIT 1) q ON true
         LEFT JOIN proc.rfq_approvals ap ON ap.rfq_id = i.rfq_id AND ap.vendor_id = i.vendor_id
        WHERE i.rfq_id = $1::uuid
        ORDER BY q.submitted_at NULLS LAST, v.legal_name`,
      [rfqId], ctx,
    );
    const shaped = bids.rows.map((b: any) => ({
      vendorId: b.vendor_id,
      vendorCode: b.vendor_code,
      vendorName: b.legal_name,
      joinedAt: b.joined_at,
      submitted: Boolean(b.quotation_id),
      submittedAt: b.submitted_at ?? null,
      state: b.state ?? null,
      total: num(b.total_amount),
      currency: b.currency ?? row.currency,
      leadTimeDays: num(b.lead_time_days),
      warrantyMonths: num(b.warranty_months),
      paymentTerms: b.payment_terms ?? null,
      notes: b.notes ?? null,
      attachments: json(b.attachments),
      // Per item: what was offered (qty may be part of the line; NULL = the full qty).
      // Only after the deadline: a sealed tender sends no lines at all.
      lines: sealed ? [] : json(b.bid_lines).map((l: any) => ({
        lineNo: Number(l.lineNo), unitPrice: num(l.unitPrice),
        offeredQty: l.offeredQty == null ? null : Number(l.offeredQty), declined: l.declined === true,
      })),
      // Approval (migration 083): more than one bidder may be approved.
      approved: Boolean(b.approved_at),
      approvedAt: b.approved_at ?? null,
      approvalNote: b.approval_note ?? null,
      email: b.email ?? null,
    }));
    const approvals = shaped.filter((b: any) => b.approved)
      .sort((a: any, b: any) => String(a.approvedAt).localeCompare(String(b.approvedAt)))
      .map((b: any) => ({ vendorId: b.vendorId, vendorName: b.vendorName, approvedAt: b.approvedAt, note: b.approvalNote }));
    const cs = row.pr_id ? await this.db.query<any>(
      `SELECT id, cs_number, state FROM proc.comparative_statements WHERE pr_id = $1::uuid ORDER BY cs_round DESC LIMIT 1`,
      [row.pr_id], ctx,
    ) : { rows: [] as any[] };

    return {
      tender: {
        ...shapeTender(row),
        prId: row.pr_id,
        prNumber: row.pr_number,
        prStage: row.pr_status,
        estimatedAmount: num(row.estimated_amount),
        sealed,
        // Direct tenders (no PR): procurement approves one bidder after the deadline.
        direct: !row.pr_id,
        approvedVendorId: row.awarded_vendor_id ?? null,
        approvedVendor: row.approved_vendor ?? null,
        approvedAt: row.awarded_at ?? null,
        approvalNote: row.award_note ?? null,
        // Every approved bidder, oldest first (the first one is also approvedVendor).
        approvals,
        // Approving stays possible after the first approval: another bidder may be approved too.
        canApprove: !row.pr_id && !sealed && row.state !== 'Cancelled'
          && new Date(row.deadline_at).getTime() <= Date.now(),
      },
      // Sealed until the deadline: who has bid is visible, prices are not.
      bids: sealed ? maskBids(shaped, rfqId) : shaped,
      cs: cs.rows[0] ? { id: cs.rows[0].id, csNumber: cs.rows[0].cs_number, state: cs.rows[0].state } : null,
    };
  }

  // ── procurement: POST /tenders — create AND publish a direct tender ───────
  /**
   * The simple tender flow: procurement writes the tender and it is live at
   * once. No PR, no requester, no HOD. Bids are sealed until the deadline,
   * then procurement approves one supplier (approve() below) and that is the end.
   */
  async create(user: { id: string; role: string; costCenterIds: string[] }, body: any) {
    if (!roleAllowed(user.role, 'procurement')) {
      throw new ForbiddenException('Only Procurement can create a tender.');
    }
    const title = String(body?.title ?? '').trim();
    if (title.length < 3 || title.length > 200) throw new BadRequestException('Give the tender a title (3–200 characters).');
    const notes = String(body?.notes ?? '').trim();
    if (notes.length > 4000) throw new BadRequestException('The description must be at most 4000 characters.');

    const deadline = new Date(body?.deadlineAt ?? '');
    if (Number.isNaN(deadline.getTime())) throw new BadRequestException('Choose a bidding deadline.');
    // proc.rfq requires deadline >= created_at + 24h; a minute of slack for the round trip.
    if (deadline.getTime() < Date.now() + 24 * 3600e3 + 60e3) {
      throw new BadRequestException('The deadline must be at least 24 hours from now.');
    }

    const items: any[] = Array.isArray(body?.items) ? body.items : [];
    if (items.length === 0) throw new BadRequestException('Add at least one item.');
    if (items.length > 50) throw new BadRequestException('A tender can have at most 50 items.');
    const lines = items.map((it, i) => {
      const description = String(it?.description ?? '').trim();
      const quantity = Number(it?.quantity);
      const uom = String(it?.uom ?? 'EA').trim() || 'EA';
      const category = String(it?.category ?? body?.category ?? '').trim();
      if (!description) throw new BadRequestException(`Item ${i + 1}: description is required.`);
      if (!Number.isFinite(quantity) || quantity <= 0) throw new BadRequestException(`Item ${i + 1}: quantity must be above 0.`);
      if (!category) throw new BadRequestException(`Item ${i + 1}: choose a category.`);
      return { description, quantity, uom, category };
    });

    const n = (v: any) => (v === null || v === undefined || v === '' ? null : Number(v));
    const budgetMin = n(body?.budgetMin), budgetMax = n(body?.budgetMax), deposit = n(body?.securityDeposit);
    for (const [k, v] of [['Minimum budget', budgetMin], ['Maximum budget', budgetMax], ['Security deposit', deposit]] as const) {
      if (v !== null && (!Number.isFinite(v) || v < 0)) throw new BadRequestException(`${k} must be a positive number.`);
    }
    if (budgetMin !== null && budgetMax !== null && budgetMin > budgetMax) {
      throw new BadRequestException('The minimum budget cannot be above the maximum.');
    }
    const currency = String(body?.currency ?? 'PKR').trim().toUpperCase() || 'PKR';
    // Sealed (default) or live auction with auto-extend (migration 082).
    const auction = auctionSettingsFrom(body);

    const ctx = { userId: user.id, role: user.role, costCenterIds: user.costCenterIds, bypassRls: true };
    // Validate every category before writing anything.
    const cats = [...new Set(lines.map(l => l.category))];
    const known = await this.db.query<any>(
      `SELECT code FROM core.categories WHERE code = ANY($1::text[])`, [`{${cats.join(',')}}`], ctx,
    );
    const knownSet = new Set(known.rows.map((r: any) => r.code));
    const unknown = cats.filter(c => !knownSet.has(c));
    if (unknown.length) throw new BadRequestException(`Unknown category: ${unknown.join(', ')}`);

    // ONE statement (audit D5): the tender, its items and the audit row are
    // written together or not at all – never a published tender with no items.
    const ins = await this.db.query<any>(
      `WITH rf AS (
         INSERT INTO proc.rfq
           (rfq_number, pr_id, created_by_user_id, deadline_at, initial_deadline_at, state, currency,
            created_at, issued_at, title, sourcing_mode, tender_notes, budget_min, budget_max, security_deposit,
            bidding_mode, auction_extend_window_minutes, auction_extend_by_minutes, auction_extend_max,
            auction_min_decrement_pct)
         VALUES (proc.fn_next_rfq_number(), NULL, $1::uuid, $2::timestamptz, $2::timestamptz, 'Open', $3,
                 now(), now(), $4, 'open_tender', $5, $6, $7, $8,
                 $9, $10, $11, $12, $13)
         RETURNING id, rfq_number, deadline_at
       ), ln AS (
         INSERT INTO proc.rfq_lines (rfq_id, pr_line_id, line_no, description, quantity, uom, category)
         SELECT rf.id, NULL, x.line_no, x.description, x.quantity, x.uom, x.category
           FROM rf, jsonb_to_recordset($14::jsonb)
                AS x(line_no int, description text, quantity numeric, uom text, category text)
         RETURNING line_no
       ), au AS (
         INSERT INTO audit.audit_log (actor_user_id, entity, entity_id, action, before, after, reason)
         SELECT $1::uuid, 'proc.rfq', rf.id, 'create', NULL,
                $15::jsonb || jsonb_build_object('rfq_number', rf.rfq_number, 'deadline_at', rf.deadline_at), NULL
           FROM rf
         RETURNING 1
       )
       SELECT rf.id, rf.rfq_number, rf.deadline_at, (SELECT count(*) FROM ln)::int AS lines FROM rf`,
      [user.id, deadline.toISOString(), currency, title, notes || null,
       budgetMin, budgetMax, deposit,
       auction.mode, auction.windowMinutes, auction.extendByMinutes, auction.maxExtensions, auction.minDecrementPct,
       JSON.stringify(lines.map((l, i) => ({ line_no: i + 1, ...l }))),
       JSON.stringify({ title, lines: lines.length, bidding: auction })],
      ctx,
    );
    const rfq = ins.rows[0];
    return { id: rfq.id, rfqNumber: rfq.rfq_number, deadlineAt: rfq.deadline_at };
  }

  // ── procurement: POST /tenders/:rfqId/approve — pick the winner ───────────
  /**
   * Approve ONE bidder and tell them by email (user request 2026-12-11).
   *
   * - Only after the deadline, only a supplier with a live bid, each supplier
   *   at most once – but procurement may approve MORE than one supplier on the
   *   same tender (proc.rfq_approvals, migration 083). Other bids are no longer
   *   rejected when one is approved, so they stay approvable.
   * - The email (subject + body, pre-written in the popup and editable) is
   *   recorded in core.email_outbox as SENT: there is no SMTP yet, so sending is
   *   marked done by hand, as the user asked. When SMTP exists this becomes
   *   'pending' and the sender delivers it.
   */
  async approve(rfqId: string, user: { id: string; role: string; costCenterIds: string[] }, body: any) {
    if (!roleAllowed(user.role, 'procurement')) {
      throw new ForbiddenException('Only Procurement can approve a supplier.');
    }
    const vendorId = String(body?.vendorId ?? '');
    if (!/^[0-9a-f-]{36}$/i.test(vendorId)) throw new BadRequestException('Choose the supplier to approve.');
    const note = String(body?.note ?? '').trim().slice(0, 1000) || null;
    const subject = String(body?.emailSubject ?? '').trim();
    const text = String(body?.emailBody ?? '').trim();
    if (!subject || subject.length > 200) throw new BadRequestException('The email needs a subject (up to 200 characters).');
    if (!text || text.length > 2000) throw new BadRequestException('The email needs a message (up to 2000 characters).');
    const ctx = { userId: user.id, role: user.role, costCenterIds: user.costCenterIds, bypassRls: true };

    const t = await this.db.query<any>(
      `SELECT id, rfq_number, state, pr_id, (deadline_at <= now()) AS past_deadline
         FROM proc.rfq WHERE id = $1::uuid AND sourcing_mode = 'open_tender'`,
      [rfqId], ctx,
    );
    const row = t.rows[0];
    if (!row) throw new NotFoundException('tender not found');
    if (row.pr_id) throw new ConflictException('This tender came from a purchase requisition; it is decided through the comparative statement.');
    if (row.state === 'Cancelled') throw new ConflictException(`${row.rfq_number} was cancelled.`);
    if (row.past_deadline !== true) throw new ConflictException('Bids are sealed until the deadline. You can approve a supplier after it passes.');

    const bid = await this.db.query<any>(
      `SELECT q.id, v.legal_name,
              COALESCE(NULLIF(v.contact_email::text, ''),
                       (SELECT u.email::text FROM core.users u WHERE u.vendor_id = v.id AND u.active ORDER BY u.created_at LIMIT 1)) AS email,
              EXISTS (SELECT 1 FROM proc.rfq_approvals a WHERE a.rfq_id = $1::uuid AND a.vendor_id = $2::uuid) AS approved
         FROM proc.quotations q JOIN core.vendors v ON v.id = q.vendor_id
        WHERE q.rfq_id = $1::uuid AND q.vendor_id = $2::uuid AND q.state IN ('Submitted', 'Awarded')
        ORDER BY q.version DESC LIMIT 1`,
      [rfqId, vendorId], ctx,
    );
    const b = bid.rows[0];
    if (!b) throw new BadRequestException('That supplier has no bid on this tender.');
    if (b.approved === true || b.approved === 't') throw new ConflictException(`${b.legal_name} is already approved on ${row.rfq_number}.`);
    if (!b.email) throw new BadRequestException(`${b.legal_name} has no email address on file, so the approval email cannot be sent.`);

    // ONE statement, so one transaction (audit D5): the approval, the bid and
    // tender state, the email record and the audit row all land together or
    // not at all. DbService runs every query() in its own psql process, so
    // separate statements could stop halfway – e.g. approved with no email –
    // and a retry would then be refused as "already approved".
    const html = text.split(/\n{2,}/).map(p => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');
    let ap: any;
    try {
      ap = await this.db.query<any>(
        `WITH ids AS (SELECT gen_random_uuid() AS aid),
         ob AS (
           INSERT INTO core.email_outbox
             (to_vendor_id, to_email, subject, body_text, body_html, template, payload, state, sent_at, rfq_id, created_by_user_id)
           SELECT $2::uuid, $6, $7, $8, $9, 'tender_approved',
                  jsonb_build_object('rfq_number', $10::text, 'approval_id', ids.aid,
                                     'delivery', 'marked sent manually (no SMTP yet)'),
                  'sent', now(), $1::uuid, $4::uuid
             FROM ids
           RETURNING id
         ), ap AS (
           -- No ON CONFLICT: a second approval of the same supplier fails the
           -- whole statement on the unique key, so no stray email is left.
           INSERT INTO proc.rfq_approvals (id, rfq_id, vendor_id, quotation_id, approved_by_user_id, note, email_outbox_id)
           SELECT ids.aid, $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, ob.id FROM ids, ob
           RETURNING id, approved_at
         ), q AS (
           UPDATE proc.quotations SET state = 'Awarded'
            WHERE id = $3::uuid AND state = 'Submitted' AND EXISTS (SELECT 1 FROM ap)
           RETURNING id
         ), r AS (
           -- The tender is Awarded from its first approval; awarded_vendor_id keeps that first one.
           UPDATE proc.rfq SET state = 'Awarded',
                  awarded_vendor_id = COALESCE(awarded_vendor_id, $2::uuid), awarded_at = COALESCE(awarded_at, now()),
                  awarded_by_user_id = COALESCE(awarded_by_user_id, $4::uuid), award_note = COALESCE(award_note, $5)
            WHERE id = $1::uuid AND EXISTS (SELECT 1 FROM ap)
           RETURNING id
         ), au AS (
           INSERT INTO audit.audit_log (actor_user_id, entity, entity_id, action, before, after, reason)
           SELECT $4::uuid, 'proc.rfq', $1::uuid, 'approve', NULL, $11::jsonb, $5 FROM ap
           RETURNING 1
         )
         SELECT ap.id, ap.approved_at, (SELECT count(*) FROM r)::int AS rfq_rows, (SELECT count(*) FROM au)::int AS audit_rows
           FROM ap`,
        [rfqId, vendorId, b.id, user.id, note, b.email, subject, text, html, row.rfq_number,
         JSON.stringify({ rfq_number: row.rfq_number, vendor_id: vendorId, vendor: b.legal_name, email_to: b.email })],
        ctx,
      );
    } catch (e: any) {
      if (/rfq_approvals|duplicate key/i.test(String(e?.message ?? ''))) {
        throw new ConflictException(`${b.legal_name} is already approved on ${row.rfq_number}.`);
      }
      throw e;
    }
    const a = ap.rows[0];
    return {
      id: rfqId, rfqNumber: row.rfq_number, state: 'Awarded',
      approvedVendor: b.legal_name, approvedAt: a.approved_at,
      email: { to: b.email, subject, status: 'sent' },
    };
  }

  // ── procurement: tender documents ──────────────────────────────────────────
  async uploadDocument(
    rfqId: string, user: { id: string; role: string; costCenterIds: string[] },
    req: any, fileName: string, contentType: string,
  ) {
    if (!roleAllowed(user.role, MANAGE_ROLES)) {
      throw new ForbiddenException('Only Procurement or CS may publish tender documents.');
    }
    const t = await this.db.query<any>(
      `SELECT id, rfq_number, state, (deadline_at > now()) AS before_deadline
         FROM proc.rfq WHERE id = $1::uuid AND sourcing_mode = 'open_tender'`,
      [rfqId], { bypassRls: true },
    );
    if (t.rows.length === 0) throw new NotFoundException('tender not found');
    if (t.rows[0].state !== 'Open' || t.rows[0].before_deadline !== true) {
      req.resume?.();
      throw new ConflictException(`Tender ${t.rows[0].rfq_number} is closed; documents can no longer be added.`);
    }
    const up = await this.attachments.uploadToParent('rfq', rfqId, user.id, user.role, user.costCenterIds, req, fileName, contentType);
    await this.db.query(
      `INSERT INTO proc.rfq_documents (rfq_id, attachment_id, created_by_user_id)
       VALUES ($1::uuid, $2::uuid, $3::uuid) ON CONFLICT DO NOTHING RETURNING rfq_id`,
      [rfqId, up.attachment_id, user.id], { bypassRls: true },
    );
    return { id: up.attachment_id, name: up.name, size: up.size_bytes, kind: up.kind };
  }

  async removeDocument(rfqId: string, attachmentId: string, user: { id: string; role: string }) {
    if (!roleAllowed(user.role, MANAGE_ROLES)) {
      throw new ForbiddenException('Only Procurement or CS may change tender documents.');
    }
    const t = await this.db.query<any>(
      `SELECT state, (deadline_at > now()) AS before_deadline FROM proc.rfq WHERE id = $1::uuid AND sourcing_mode = 'open_tender'`,
      [rfqId], { bypassRls: true },
    );
    if (t.rows.length === 0) throw new NotFoundException('tender not found');
    if (t.rows[0].state !== 'Open' || t.rows[0].before_deadline !== true) {
      throw new ConflictException('The tender is closed; its documents are part of the record now.');
    }
    const r = await this.db.query<any>(
      `DELETE FROM proc.rfq_documents WHERE rfq_id = $1::uuid AND attachment_id = $2::uuid RETURNING attachment_id`,
      [rfqId, attachmentId], { bypassRls: true },
    );
    if (r.rows.length === 0) throw new NotFoundException('document not found on this tender');
    return { removed: attachmentId };
  }

  // ── public: GET /public/tenders, /public/tenders/:id ──────────────────────
  async publicList(status?: string) {
    const which = status === 'closed' ? 'closed' : status === 'all' ? 'all' : 'open';
    const filter = which === 'open'
      ? `AND rf.state = 'Open' AND rf.deadline_at > now()`
      : which === 'closed'
        ? `AND NOT (rf.state = 'Open' AND rf.deadline_at > now()) AND rf.deadline_at > now() - interval '90 days'`
        : `AND rf.deadline_at > now() - interval '90 days'`;
    // Open tenders first, soonest deadline first; then closed tenders NEWEST
    // first (audit D7 / PPAF-47). Closed used to be oldest first too, so once
    // there were more than 200 the tenders that had JUST closed – the ones
    // people are waiting on – were the ones cut off.
    const r = await this.db.query<any>(
      `${TENDER_SELECT} ${filter}
        ORDER BY (rf.state = 'Open' AND rf.deadline_at > now()) DESC,
                 CASE WHEN rf.state = 'Open' AND rf.deadline_at > now() THEN rf.deadline_at END ASC,
                 rf.deadline_at DESC
        LIMIT 200`,
      [], { bypassRls: true },
    );
    const rows = r.rows.map((x: any) => PUBLIC(shapeTender(x)));
    const stats = await this.db.query<any>(
      `SELECT count(*) FILTER (WHERE rf.state = 'Open' AND rf.deadline_at > now())::int AS open,
              count(*) FILTER (WHERE rf.state = 'Open' AND rf.deadline_at > now()
                                 AND rf.deadline_at < now() + interval '3 days')::int AS closing_soon,
              (SELECT count(*)::int FROM core.vendors WHERE state IN ('Active','Approved')) AS suppliers
         FROM proc.rfq rf WHERE rf.sourcing_mode = 'open_tender' AND rf.state <> 'Cancelled'`,
      [], { bypassRls: true },
    );
    const s = stats.rows[0] ?? {};
    return {
      tenders: rows,
      stats: { open: Number(s.open ?? 0), closingSoon: Number(s.closing_soon ?? 0), suppliers: Number(s.suppliers ?? 0) },
    };
  }

  /**
   * The public cards of exactly these tenders (comma-separated ids, at most
   * 500). Same public shape as the board and the detail page: nothing here is
   * more than /public/tenders/:id already shows one at a time. Unknown ids are
   * simply absent.
   */
  async publicByIds(idsCsv: string) {
    const ids = [...new Set(String(idsCsv).split(',').map(s => s.trim()).filter(Boolean))];
    if (ids.length > 500) throw new BadRequestException('At most 500 tender ids per request.');
    if (ids.some(id => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) {
      throw new BadRequestException('ids must be tender ids (UUIDs), separated by commas.');
    }
    if (ids.length === 0) return { tenders: [] };
    const r = await this.db.query<any>(`${TENDER_SELECT} AND rf.id = ANY($1::uuid[])`, [ids], { bypassRls: true });
    return { tenders: r.rows.map((x: any) => PUBLIC(shapeTender(x))) };
  }

  async publicDetail(rfqId: string) {
    const r = await this.db.query<any>(`${TENDER_SELECT} AND rf.id = $1::uuid`, [rfqId], { bypassRls: true });
    if (r.rows.length === 0) throw new NotFoundException('tender not found');
    return PUBLIC(shapeTender(r.rows[0]));
  }

  // ── supplier: GET /supplier/tenders/:rfqId ─────────────────────────────────
  /**
   * The small view of a tender that a live page polls every few seconds
   * (live auction, 2026-12-11). Never a name; prices only as "the lowest bid"
   * (auctions only – a sealed tender shows none) and, for a supplier, its own
   * total and position. `serverNow` lets the page count down by the server's
   * clock, not the visitor's.
   */
  async live(rfqId: string, user: { id: string; role: string; costCenterIds: string[]; vendorId?: string | null }, audience: 'manager' | 'supplier') {
    if (audience === 'manager' && !roleAllowed(user.role, MANAGE_ROLES)) {
      throw new ForbiddenException('Tender management is for Procurement and CS.');
    }
    if (audience === 'supplier' && !user.vendorId) throw new ForbiddenException('Supplier accounts only.');
    const ctx = { userId: user.id, role: user.role, costCenterIds: user.costCenterIds, bypassRls: true };
    const r = await this.db.query<any>(
      `SELECT rf.id, rf.rfq_number, rf.state, rf.currency, rf.deadline_at, rf.initial_deadline_at, rf.bidding_mode,
              rf.auction_extend_window_minutes, rf.auction_extend_by_minutes, rf.auction_extend_max,
              rf.auction_extend_count, rf.auction_min_decrement_pct,
              (rf.state = 'Open' AND rf.deadline_at > now()) AS accepting, now() AS server_now,
              (SELECT count(DISTINCT q.vendor_id)::int FROM proc.quotations q
                WHERE q.rfq_id = rf.id AND q.state = 'Submitted') AS bidders,
              (SELECT min(q.total_amount) FROM proc.quotations q
                WHERE q.rfq_id = rf.id AND q.state = 'Submitted') AS lowest
         FROM proc.rfq rf
        WHERE rf.id = $1::uuid AND rf.sourcing_mode = 'open_tender'`,
      [rfqId], ctx,
    );
    if (r.rows.length === 0) throw new NotFoundException('tender not found');
    const t = r.rows[0];
    const isAuction = t.bidding_mode === 'auction';
    const out: any = {
      rfqId: t.id, rfqNumber: t.rfq_number, state: t.state, currency: t.currency,
      serverNow: t.server_now, accepting: t.accepting === true || t.accepting === 't',
      deadlineAt: t.deadline_at, originalDeadlineAt: t.initial_deadline_at ?? null,
      biddingMode: isAuction ? 'auction' : 'sealed',
      auction: isAuction ? {
        windowMinutes: num(t.auction_extend_window_minutes), extendByMinutes: num(t.auction_extend_by_minutes),
        maxExtensions: num(t.auction_extend_max), extensionsUsed: num(t.auction_extend_count) ?? 0,
        minDecrementPct: num(t.auction_min_decrement_pct),
      } : null,
      bidders: Number(t.bidders ?? 0),
      // The lowest bid is the point of an auction; a sealed tender never shows one.
      lowestTotal: isAuction ? num(t.lowest) : null,
    };

    if (audience === 'supplier') {
      // A bidder never learns that the deadline can move (forBidders): only the
      // current deadline and the minimum drop.
      out.originalDeadlineAt = null;
      if (out.auction) out.auction = { minDecrementPct: out.auction.minDecrementPct };
      // A sealed tender tells a bidder nothing about the competition, not even how many.
      if (!isAuction) out.bidders = null;
      // A bidder never sees another bidder's price – not even the lowest bid
      // (user decision 2026-12-11). Only its own total, below.
      out.lowestTotal = null;
      // Same rule as the supplier tender page: joined, or in one of its categories.
      const mine = await this.db.query<any>(
        `SELECT EXISTS (SELECT 1 FROM proc.rfq_invitations i WHERE i.rfq_id = $1::uuid AND i.vendor_id = $2::uuid) AS joined,
                EXISTS (SELECT 1 FROM proc.rfq_lines rl
                          LEFT JOIN proc.pr_lines pl ON pl.id = rl.pr_line_id
                          JOIN core.categories c ON c.code = COALESCE(rl.category, pl.category)
                          JOIN core.vendor_categories vc ON vc.category_id = c.id AND vc.is_active
                         WHERE rl.rfq_id = $1::uuid AND vc.vendor_id = $2::uuid) AS in_category,
                -- My own live total only. No position: bidders are not told where
                -- they rank (user decision 2026-12-11).
                (SELECT q.total_amount FROM proc.quotations q
                  WHERE q.rfq_id = $1::uuid AND q.vendor_id = $2::uuid AND q.state = 'Submitted'
                  ORDER BY q.version DESC LIMIT 1) AS me`,
        [rfqId, user.vendorId], ctx,
      );
      const m = mine.rows[0] ?? {};
      const yes = (v: unknown) => v === true || v === 't';
      if (!yes(m.joined) && !yes(m.in_category)) throw new NotFoundException('tender not found');
      out.me = m.me === null || m.me === undefined ? null : { total: Number(m.me) };
    } else {
      const ext = await this.db.query<any>(
        `SELECT n, old_deadline, new_deadline, created_at FROM proc.rfq_extensions WHERE rfq_id = $1::uuid ORDER BY n`,
        [rfqId], ctx,
      );
      out.extensions = ext.rows.map((e: any) => ({ n: Number(e.n), from: e.old_deadline, to: e.new_deadline, at: e.created_at }));
    }
    return out;
  }

  async supplierDetail(rfqId: string, user: { id: string; role: string; costCenterIds: string[]; vendorId: string }) {
    const ctx = { userId: user.id, role: user.role, costCenterIds: user.costCenterIds, bypassRls: true };
    const r = await this.db.query<any>(
      `${TENDER_SELECT} AND rf.id = $1::uuid`, [rfqId], ctx,
    );
    if (r.rows.length === 0) throw new NotFoundException('tender not found');
    const t = shapeTender(r.rows[0]);

    const me = await this.db.query<any>(
      `SELECT i.id AS invitation_id,
              EXISTS (SELECT 1 FROM proc.rfq_lines rl
                        LEFT JOIN proc.pr_lines pl ON pl.id = rl.pr_line_id
                        JOIN core.categories c ON c.code = COALESCE(rl.category, pl.category)
                        JOIN core.vendor_categories vc ON vc.category_id = c.id AND vc.is_active
                       WHERE rl.rfq_id = $1::uuid AND vc.vendor_id = $2::uuid) AS in_category,
              q.version, q.total_amount, q.submitted_at, q.state AS quote_state, q.lead_time_days,
              q.warranty_months, q.payment_terms, q.notes,
              COALESCE((SELECT jsonb_agg(jsonb_build_object('lineNo', ql.rfq_line_no, 'unitPrice', ql.unit_price, 'offeredQty', ql.offered_qty, 'declined', ql.declined) ORDER BY ql.rfq_line_no)
                          FROM proc.quotation_lines ql WHERE ql.quotation_id = q.id), '[]'::jsonb) AS bid_lines,
              COALESCE((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name))
                          FROM proc.quotation_attachments qa JOIN core.attachment_registry a ON a.id = qa.attachment_id
                         WHERE qa.quotation_id = q.id), '[]'::jsonb) AS bid_docs
         FROM (SELECT 1) one
         LEFT JOIN proc.rfq_invitations i ON i.rfq_id = $1::uuid AND i.vendor_id = $2::uuid
         LEFT JOIN LATERAL (
           SELECT * FROM proc.quotations qq
            WHERE qq.rfq_id = $1::uuid AND qq.vendor_id = $2::uuid AND qq.state IN ('Submitted','Awarded','Rejected')
            ORDER BY qq.version DESC LIMIT 1) q ON true`,
      [rfqId, user.vendorId], ctx,
    );
    const m = me.rows[0] ?? {};
    const hasBid = m.version !== null && m.version !== undefined;
    // A tender outside this supplier's categories is not theirs to see — unless
    // they already joined it (then it stays in My Tenders).
    if (!m.invitation_id && m.in_category !== true) throw new NotFoundException('tender not found');

    return {
      tender: forBidders(t),
      invitationId: m.invitation_id ?? null,
      eligible: m.in_category === true,
      // Sealed: one bid, final. Live auction: bid again (lower) until the deadline.
      canBid: t.accepting && m.in_category === true && (t.biddingMode === 'auction' || !hasBid),
      myBid: hasBid
        ? {
            version: Number(m.version),
            total: num(m.total_amount),
            submittedAt: m.submitted_at,
            state: m.quote_state,
            leadTimeDays: num(m.lead_time_days),
            warrantyMonths: num(m.warranty_months),
            paymentTerms: m.payment_terms ?? null,
            remarks: m.notes ?? null,
            lines: json(m.bid_lines).map((l: any) => ({ lineNo: Number(l.lineNo), unitPrice: num(l.unitPrice), offeredQty: l.offeredQty == null ? null : Number(l.offeredQty), declined: l.declined === true })),
            documents: json(m.bid_docs),
          }
        : null,
    };
  }

  // ── supplier: POST /supplier/tenders/:rfqId/documents ──────────────────────
  async supplierUpload(
    rfqId: string, user: { id: string; role: string; costCenterIds: string[]; vendorId: string },
    req: any, fileName: string, contentType: string,
  ) {
    const ok = await this.db.query<any>(
      `SELECT rf.rfq_number, (rf.state = 'Open' AND rf.deadline_at > now()) AS accepting,
              EXISTS (SELECT 1 FROM proc.rfq_invitations i WHERE i.rfq_id = rf.id AND i.vendor_id = $2::uuid) AS joined
         FROM proc.rfq rf WHERE rf.id = $1::uuid AND rf.sourcing_mode = 'open_tender'`,
      [rfqId, user.vendorId], { bypassRls: true },
    );
    if (ok.rows.length === 0) { req.resume?.(); throw new NotFoundException('tender not found'); }
    const t = ok.rows[0];
    if (t.joined !== true) { req.resume?.(); throw new BadRequestException('Open the tender to bid before uploading a document.'); }
    if (t.accepting !== true) { req.resume?.(); throw new ConflictException(`Tender ${t.rfq_number} is closed for bidding.`); }
    // Prefix the supplier's code: every bid document hangs off the same RFQ, and
    // the registry allows one ACTIVE file per (parent, name) — two suppliers both
    // sending "quote.pdf" would otherwise collide and the second upload fail.
    const code = await this.db.query<any>(`SELECT vendor_code FROM core.vendors WHERE id = $1::uuid`, [user.vendorId], { bypassRls: true });
    const stored = `${code.rows[0]?.vendor_code ?? 'supplier'}__${fileName}`;
    const up = await this.attachments.uploadToParent('rfq', rfqId, user.id, user.role, user.costCenterIds, req, stored, contentType);
    return { id: up.attachment_id, name: up.name, size: up.size_bytes, kind: up.kind };
  }

  async documentFile(rfqId: string, attachmentId: string) {
    return this.attachments.openTenderDocument(rfqId, attachmentId);
  }
}

/**
 * What the public pages may see: everything published, nothing internal.
 * The requesting department is internal (audit B7: this used to take it out
 * and put it straight back); no public page shows it.
 */
function PUBLIC(t: ReturnType<typeof shapeTender>) {
  const { department: _internal, ...rest } = forBidders(t);
  return rest;
}

/**
 * What a bidder (and the public) may know about a live auction (user decision
 * 2026-12-11): that it IS one, and the minimum drop per bid – but NOT that the
 * deadline can move. Otherwise everyone waits for the extra time instead of
 * bidding. So no trigger window, extension size, maximum, extensions used or
 * original deadline; a supplier only ever sees the current deadline.
 */
function forBidders<T extends { auction: any }>(t: T): T {
  if (!t.auction) return t;
  return { ...t, auction: { minDecrementPct: t.auction.minDecrementPct ?? null } };
}
