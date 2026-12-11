// `/supplier/tenders/:id` — one tender, and the supplier's ONE final bid.
//
// Flow: Prepare bid (joins the tender, which loads the line form) -> enter unit
// prices and terms -> optionally attach a document -> Review -> confirm that
// the bid is final -> submit. After that the bid is read-only.

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import Shell from '../../../components/Shell';
import { api, uploadFile } from '../../../lib/api';
import { useSession } from '../../../lib/session';
import { TenderInfo } from '../../../components/tenders/TenderInfo';
import { AuctionLivePanel, useLive } from '../../../components/tenders/AuctionLive';
import { type Tender, Icon, StatusBadge, fmtDate, money, timeLeft, fileSize } from '../../../components/tenders/kit';
// Delivery, warranty and payment are picked as DATES. The quotation stores
// days / months (that is what the CS scoring compares), so a date becomes
// "N days" / "N months" counted from today.
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fromToday = (days = 0, months = 0) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setMonth(d.getMonth() + months); d.setDate(d.getDate() + days); return ymd(d); };
const parseYmd = (s: string) => { const [y, m, d] = s.split('-').map(Number); return y && m && d ? new Date(y, m - 1, d) : null; };
function daysFromToday(s: string): number | null {
  const d = parseYmd(s); if (!d) return null;
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - t.getTime()) / 86400e3);
}
function monthsFromToday(s: string): number | null {
  const d = parseYmd(s); if (!d) return null;
  const t = new Date();
  return (d.getFullYear() - t.getFullYear()) * 12 + (d.getMonth() - t.getMonth()) - (d.getDate() < t.getDate() ? 1 : 0);
}
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const longDate = (s: string) => parseYmd(s)?.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) ?? s;

type MyBid = {
  version: number; total: number | null; submittedAt: string; state: string;
  leadTimeDays: number | null; warrantyMonths: number | null; paymentTerms: string | null; remarks: string | null;
  lines: Array<{ lineNo: number; unitPrice: number | null; offeredQty?: number | null; declined?: boolean }>;
  documents: Array<{ id: string; name: string }>;
};
type Detail = { tender: Tender; invitationId: string | null; eligible: boolean; canBid: boolean; myBid: MyBid | null };
// qty = what the tender asks for; offerQty = what this bidder offers (0 = skip the item).
type FormLine = { lineNo: number; description: string; qty: number; uom: string; offerQty: number | null; unitPrice: number | null };
const fmtNum = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 3 });
// "1,250.50" / " 300 " from a pasted Excel cell -> 1250.5; blank -> null; junk -> NaN.
const cellNum = (s: string) => { const v = s.replace(/[,\s]/g, ''); return v === '' ? null : Number(v); };

const OUTCOME: Record<string, { cls: string; label: string; note: string }> = {
  // Short on purpose: the badge says it; a note only where there is a next step.
  Won: { cls: 'won', label: 'You won this tender', note: 'Procurement will contact you with the purchase order.' },
  'Not selected': { cls: 'lost', label: 'Not selected', note: '' },
  'Tender closed': { cls: 'closed', label: 'Bidding closed', note: 'Result pending.' },
  Submitted: { cls: 'draft', label: 'Bid submitted', note: '' },
};

export default function SupplierTender() {
  const router = useRouter();
  const id = typeof router.query.id === 'string' ? router.query.id : '';
  const { session, ready } = useSession();
  const [d, setD] = useState<Detail | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // bid form
  const [inv, setInv] = useState<string | null>(null);
  const [lines, setLines] = useState<FormLine[] | null>(null);
  const [terms, setTerms] = useState<{ deliveryBy: string; warrantyUntil: string; paymentBy: string; remarks: string }>({
    deliveryBy: fromToday(7), warrantyUntil: fromToday(0, 36), paymentBy: fromToday(60), remarks: '',
  });
  const leadDays = daysFromToday(terms.deliveryBy);
  const warrantyMo = monthsFromToday(terms.warrantyUntil);
  const payDays = daysFromToday(terms.paymentBy);
  const termsErr = leadDays === null || leadDays < 1 ? 'Choose a delivery date after today.'
    : warrantyMo === null || warrantyMo < 1 ? 'The warranty must run at least one month.'
    : payDays === null || payDays < 1 ? 'Choose a payment date after today.' : null;
  const [doc, setDoc] = useState<{ id: string; name: string; size: number | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  // Live auction: poll the live view; reload the page when the auction closes.
  // When the deadline moves the timer simply shows the new time – the bidder is
  // never told that it was extended (user decision 2026-12-11).
  const isAuction = d?.tender.biddingMode === 'auction';
  const [liveKey, setLiveKey] = useState(0);
  const { live, offset } = useLive(isAuction && id ? `/supplier/tenders/${id}/live?r=${liveKey}` : null, (kind) => {
    if (kind === 'closed') { setLines(null); load(); }
  });
  // When the live deadline differs from the one on the page (an extension),
  // reload the tender so its facts and the subtitle show the new deadline too.
  useEffect(() => {
    if (live && d && live.deadlineAt && new Date(live.deadlineAt).getTime() !== new Date(d.tender.deadlineAt).getTime()) load();
  }, [live?.deadlineAt]);
  // A new auction bid must beat my current one (and by the minimum drop).
  const myTotal = d?.myBid?.total ?? null;
  const minPct = d?.tender.auction?.minDecrementPct ?? null;
  // With a minimum drop: at most this much. Without one: anything below myTotal.
  const ceiling = isAuction && myTotal !== null && minPct ? Math.floor(myTotal * (1 - minPct / 100) * 100) / 100 : null;

  async function load() {
    try {
      const [r, m] = await Promise.all([
        api.get<Detail>(`/supplier/tenders/${id}`),
        api.get<{ myBids: Array<{ rfqId: string; status: string }> }>('/supplier/tenders'),
      ]);
      setD(r.data);
      setStatus(m.data.myBids.find(b => b.rfqId === id)?.status ?? null);
      setInv(r.data.invitationId);
      setErr(null);
    } catch (e: any) {
      setErr(e.message);
    }
  }

  useEffect(() => {
    if (!ready) return;
    if (!session) { router.replace(`/?next=${encodeURIComponent(`/supplier/tenders/${id}`)}`); return; }
    if (id) load();
  }, [ready, session, id]);

  // Partial quantity (50 of 100) only where the tender allows it; else the full quantity.
  const partial = d?.tender.partialQty === true;
  const effQty = (l: FormLine) => (partial ? l.offerQty : l.qty);
  const rowErr = (l: FormLine): string | null => {
    const q = effQty(l);
    if (q === null || !Number.isFinite(q) || q < 0) return 'Enter a quantity';
    if (q > l.qty) return `At most ${fmtNum(l.qty)}`;
    if (q > 0 && (l.unitPrice === null || !Number.isFinite(l.unitPrice) || l.unitPrice < 0)) return 'Enter a price';
    return null;
  };
  const total = useMemo(() => {
    if (!lines) return null;
    if (lines.some(l => rowErr(l) !== null)) return null;
    const bid = lines.filter(l => (effQty(l) as number) > 0);
    if (bid.length === 0) return null;
    return bid.reduce((s, l) => s + (l.unitPrice as number) * (effQty(l) as number), 0);
  }, [lines, partial]);
  const bidCount = lines ? lines.filter(l => (effQty(l) ?? 0) > 0).length : 0;

  // Excel keys: Enter / arrows move up and down a column; paste fills down (and across).
  const COLS = partial ? ['qty', 'price'] as const : ['price'] as const;
  function focusCell(col: string, row: number) {
    const el = document.querySelector<HTMLInputElement>(`[data-cell="${col}-${row}"]`);
    if (el) { el.focus(); el.select(); }
  }
  function cellKey(e: React.KeyboardEvent<HTMLInputElement>, col: string, row: number) {
    const down = (e.key === 'Enter' && !e.shiftKey) || e.key === 'ArrowDown';
    const up = (e.key === 'Enter' && e.shiftKey) || e.key === 'ArrowUp';
    if (!down && !up) return;
    e.preventDefault();
    focusCell(col, row + (down ? 1 : -1));
  }
  function setCell(row: number, col: string, v: number | null) {
    setLines(ls => ls!.map((x, j) => j !== row ? x : col === 'qty' ? { ...x, offerQty: v } : { ...x, unitPrice: v }));
  }
  function cellPaste(e: React.ClipboardEvent<HTMLInputElement>, col: string, row: number) {
    const text = e.clipboardData.getData('text');
    if (!/[\t\n]/.test(text.trim())) return; // one value: normal paste
    e.preventDefault();
    const grid = text.replace(/\r/g, '').replace(/\n$/, '').split('\n').map(r => r.split('\t'));
    const c0 = (COLS as readonly string[]).indexOf(col);
    setLines(ls => ls!.map((x, j) => {
      const r = grid[j - row];
      if (!r) return x;
      let y = { ...x };
      r.forEach((cell, k) => {
        const c = COLS[c0 + k];
        if (!c) return;
        const v = cellNum(cell);
        y = c === 'qty' ? { ...y, offerQty: v } : { ...y, unitPrice: v };
      });
      return y;
    }));
  }
  const tooHigh = isAuction && myTotal !== null && total !== null
    && (ceiling !== null ? total > ceiling : total >= myTotal);

  async function prepare() {
    setBusy('prepare'); setFormErr(null);
    try {
      let invitationId = inv;
      if (!invitationId) {
        const j = await api.post<{ invitationId: string }>(`/supplier/tenders/${id}/join`);
        invitationId = j.data.invitationId;
        setInv(invitationId);
      }
      const f = await api.get<any>(`/supplier/rfq/${invitationId}`);
      // Auction re-bid: start from my current prices, so lowering one is one edit.
      const mine = new Map((d?.myBid?.lines ?? []).map(l => [l.lineNo, l.unitPrice]));
      setLines((f.data.lines ?? []).map((l: any) => ({
        lineNo: l.lineNo, description: l.description, qty: Number(l.qty ?? 0), uom: l.uom,
        offerQty: Number(l.qty ?? 0),
        unitPrice: isAuction ? (mine.get(l.lineNo) ?? null) : null,
      })));
    } catch (e: any) {
      setFormErr(e.message);
    } finally {
      setBusy(null);
    }
  }

  async function attach(file: File | undefined) {
    if (!file) return;
    setBusy('upload'); setFormErr(null);
    try {
      const r = await uploadFile(`/supplier/tenders/${id}/documents`, file);
      setDoc({ id: r.id, name: file.name, size: r.size ?? file.size });
    } catch (e: any) {
      setFormErr(e.message);
    } finally {
      setBusy(null);
    }
  }

  async function submit() {
    if (!inv || !lines || total === null) return;
    setBusy('submit'); setFormErr(null);
    try {
      await api.post(`/supplier/rfq/${inv}/quote`, {
        lines: lines.map(l => {
          const q = effQty(l) as number;
          return { lineNo: l.lineNo, unitPrice: q === 0 ? null : l.unitPrice, ...(partial ? { qty: q } : {}) };
        }),
        totalAmount: total,
        leadTime: plural(leadDays as number, 'day'), warranty: plural(warrantyMo as number, 'month'),
        paymentTerms: plural(payDays as number, 'day'),
        remarks: terms.remarks || undefined,
        ...(doc ? { attachmentId: doc.id } : {}),
      });
      setConfirming(false);
      setLines(null);
      setLiveKey(k => k + 1);
      await load();
    } catch (e: any) {
      setConfirming(false);
      setFormErr(e.message);
    } finally {
      setBusy(null);
    }
  }

  if (!ready || !session) return null;
  const t = d?.tender;
  const showForm = !!d && d.canBid && !!lines && (!d.myBid || isAuction);
  const o = status ? OUTCOME[status] : null;

  return (
    <Shell title={t?.title ?? 'Tender'} screenId="supplier-tenders" subtitle={t ? `${t.rfqNumber} · closes ${fmtDate(t.deadlineAt)}` : undefined}>
      <p className="text-sm" style={{ marginBottom: 12 }}><Link href="/supplier/tenders">&larr; Back to tenders</Link></p>
      {err && <div className="alert danger">{err}</div>}
      {!d && !err && <div className="tp-empty">Loading…</div>}

      {/* ── bid sheet: one row per item, Excel-style ── */}
      {d && t && showForm && lines && (
        <div className="card" data-bid-form="" style={{ marginBottom: 16 }}>
          <div className="card-b">
            <h3 style={{ fontSize: 16, fontWeight: 800, color: 'var(--navy)', marginBottom: 10 }}>{d.myBid ? 'New bid' : 'Your bid'}</h3>
            {formErr && <div className="alert danger">{formErr}</div>}
            <div className="xl-wrap">
              <table className="xl-sheet" data-bid-sheet="">
                <thead>
                  <tr>
                    <th className="rn">#</th>
                    <th>Item</th>
                    <th className="num">Required</th>
                    <th>UoM</th>
                    <th className="num">Offer qty</th>
                    <th className="num">Unit price ({t.currency})</th>
                    <th className="num">Line total</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => {
                    const q = effQty(l);
                    const e = rowErr(l);
                    const skip = q === 0;
                    return (
                      <tr key={l.lineNo} className={skip ? 'skip' : e ? 'bad' : ''} data-bid-row={l.lineNo}>
                        <td className="rn">{i + 1}</td>
                        <td>{l.description}</td>
                        <td className="num">{fmtNum(l.qty)}</td>
                        <td>{l.uom}</td>
                        {partial ? (
                          <td className="in">
                            <input type="number" min={0} max={l.qty} step="any" value={l.offerQty ?? ''}
                                   data-bid-qty={l.lineNo} data-cell={`qty-${i}`} title={e ?? ''}
                                   onKeyDown={ev => cellKey(ev, 'qty', i)} onPaste={ev => cellPaste(ev, 'qty', i)}
                                   onChange={ev => setCell(i, 'qty', ev.target.value === '' ? null : Number(ev.target.value))} />
                          </td>
                        ) : (
                          <td className="num">{fmtNum(l.qty)}</td>
                        )}
                        <td className="in">
                          <input type="number" min={0} step="0.01" value={skip ? '' : l.unitPrice ?? ''} disabled={skip}
                                 placeholder={skip ? 'No bid' : ''} data-bid-price={l.lineNo} data-cell={`price-${i}`} title={e ?? ''}
                                 onKeyDown={ev => cellKey(ev, 'price', i)} onPaste={ev => cellPaste(ev, 'price', i)}
                                 onChange={ev => setCell(i, 'price', ev.target.value === '' ? null : Number(ev.target.value))} />
                        </td>
                        <td className="num" data-bid-line-total={l.lineNo}>
                          {e ? <span className="xl-err">{e}</span>
                            : skip ? <span className="text-mute">No bid</span>
                            : money((l.unitPrice as number) * (q as number), t.currency)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={5}>Total{partial && lines.length > 1 ? ` · ${bidCount} of ${lines.length} items` : ''}</td>
                    <td></td>
                    <td className="num" data-bid-total="">{total === null ? (bidCount === 0 && lines.every(l => rowErr(l) === null) ? 'Bid on at least one item' : 'Enter every unit price') : money(total, t.currency)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
            {tooHigh && <div className="text-sm" style={{ color: 'var(--danger)', marginTop: 6 }} data-bid-too-high="">
              {ceiling !== null ? `Must be ${money(ceiling, t.currency)} or less.` : `Must be below ${money(myTotal, t.currency)}.`}
            </div>}

            <div className="xl-terms">
              <label className="field"><span className="lbl">Delivery by</span>
                <input type="date" value={terms.deliveryBy} min={fromToday(1)} data-bid-delivery=""
                       onChange={e => setTerms({ ...terms, deliveryBy: e.target.value })} />
                <span className="text-sm text-mute">{leadDays !== null && leadDays >= 1 ? `${plural(leadDays, 'day')} from today` : 'Pick a date after today'}</span>
              </label>
              <label className="field"><span className="lbl">Warranty until</span>
                <input type="date" value={terms.warrantyUntil} min={fromToday(0, 1)} data-bid-warranty=""
                       onChange={e => setTerms({ ...terms, warrantyUntil: e.target.value })} />
                <span className="text-sm text-mute">{warrantyMo !== null && warrantyMo >= 1 ? `${plural(warrantyMo, 'month')} of warranty` : 'At least one month'}</span>
              </label>
              <label className="field"><span className="lbl">Payment due by</span>
                <input type="date" value={terms.paymentBy} min={fromToday(1)} data-bid-payment=""
                       onChange={e => setTerms({ ...terms, paymentBy: e.target.value })} />
                <span className="text-sm text-mute">{payDays !== null && payDays >= 1 ? `${plural(payDays, 'day')} payment terms` : 'Pick a date after today'}</span>
              </label>
              <label className="field"><span className="lbl">Remarks (optional)</span>
                <textarea rows={2} maxLength={2000} value={terms.remarks} onChange={e => setTerms({ ...terms, remarks: e.target.value })} />
              </label>
            </div>
            {termsErr && <div className="text-sm" style={{ color: 'var(--danger)', marginBottom: 8 }} data-bid-terms-err="">{termsErr}</div>}

            <div className="xl-actions">
              {doc ? (
                <div className="tp-doc" data-bid-doc="" style={{ flex: 1 }}>
                  <Icon name="check" color="var(--success)" />
                  <span style={{ flex: 1 }}><span className="tp-doc-name">{doc.name}</span> <span className="text-sm text-mute">{fileSize(doc.size)}</span></span>
                  <button type="button" className="btn sm ghost" onClick={() => setDoc(null)}>Remove</button>
                </div>
              ) : (
                <label className="tp-doc" style={{ cursor: 'pointer', borderStyle: 'dashed', flex: 1 }}>
                  <Icon name="upload" color="var(--accent)" />
                  <span className="text-sm">{busy === 'upload' ? 'Uploading…' : 'Quotation document (optional): PDF, Word, Excel or image'}</span>
                  <input type="file" style={{ display: 'none' }} data-bid-file=""
                         onChange={e => attach(e.target.files?.[0])} disabled={busy === 'upload'} />
                </label>
              )}
              {d.myBid && (
                <button className="btn ghost" onClick={() => { setLines(null); setFormErr(null); }}>Cancel</button>
              )}
              <button className="btn primary" disabled={total === null || termsErr !== null || busy !== null || tooHigh}
                      onClick={() => setConfirming(true)} data-review-bid="">
                Review bid
              </button>
            </div>
          </div>
        </div>
      )}

      {d && t && (
        <div className="tp-detail" style={showForm && !isAuction ? { gridTemplateColumns: '1fr' } : undefined}>
          <TenderInfo t={t} />

          <div className="tp-sticky" style={showForm && !isAuction ? { display: 'none' } : undefined}>
            <div className="card" data-bid-panel="">
              <div className="card-b">
                {/* ── live auction: countdown, lowest bid, my position ── */}
                {isAuction && live && <div style={{ marginBottom: 14 }}><AuctionLivePanel live={live} offset={offset} /></div>}

                {/* ── already bid: read-only (hidden while placing a lower auction bid) ── */}
                {d.myBid && !lines && (
                  <div data-my-bid-summary="">
                    {o && <div style={{ marginBottom: 8 }}><StatusBadge cls={o.cls}>{o.label}</StatusBadge></div>}
                    <div className="text-sm text-mute">Your bid</div>
                    <div className="tp-countdown">{money(d.myBid.total, t.currency)}</div>
                    <div className="text-sm text-mute" style={{ marginBottom: 10 }}>Submitted {fmtDate(d.myBid.submittedAt)}</div>
                    <div className="xl-wrap" style={{ marginBottom: 10 }}>
                      <table className="xl-sheet" data-my-bid-lines="">
                        <thead><tr><th>Item</th><th className="num">Qty</th><th className="num">Unit price</th><th className="num">Total</th></tr></thead>
                        <tbody>
                          {d.myBid.lines.map(l => {
                            const tl = t.lines.find(x => x.lineNo === l.lineNo);
                            const q = l.declined ? 0 : (l.offeredQty ?? tl?.quantity ?? 0);
                            return (
                              <tr key={l.lineNo} className={l.declined ? 'skip' : ''} data-my-bid-line={l.lineNo}>
                                <td>{tl?.description ?? `Line ${l.lineNo}`}</td>
                                <td className="num" data-my-bid-qty={l.lineNo}>{l.declined ? '—' : `${fmtNum(q)} ${tl?.uom ?? ''}`}</td>
                                <td className="num">{l.declined ? '—' : money(l.unitPrice, t.currency)}</td>
                                <td className="num">{l.declined ? 'No bid' : money((l.unitPrice ?? 0) * q, t.currency)}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    <div className="text-sm" style={{ lineHeight: 1.8 }}>
                      Delivery <b>{d.myBid.leadTimeDays ?? '—'} days</b> · Warranty <b>{d.myBid.warrantyMonths ?? '—'} months</b><br />
                      Payment <b>{d.myBid.paymentTerms ?? '—'}</b>
                    </div>
                    {d.myBid.documents.map(x => (
                      <div key={x.id} className="tp-doc" style={{ marginTop: 8 }}><Icon name="doc" color="var(--accent)" /><span className="tp-doc-name">{x.name}</span></div>
                    ))}
                    {o?.note && !(isAuction && d.canBid) && <p className="text-sm text-mute" style={{ marginTop: 10 }}>{o.note}</p>}
                    {isAuction && d.canBid && (
                      <button className="btn primary" style={{ width: '100%', justifyContent: 'center', marginTop: 10 }} onClick={prepare}
                              disabled={busy === 'prepare'} data-lower-bid="">
                        {busy === 'prepare' ? 'Opening…' : 'Place a lower bid'}
                      </button>
                    )}
                    {formErr && !lines && <div className="alert danger" style={{ marginTop: 10 }}>{formErr}</div>}
                  </div>
                )}

                {/* ── can bid ── */}
                {!d.myBid && d.canBid && !lines && (
                  <div>
                    {/* An auction's timer is in the live panel above. */}
                    {!isAuction && (<>
                      <div className="text-sm text-mute">Bidding closes in</div>
                      <div className="tp-countdown">{timeLeft(t.deadlineAt).replace(' left', '')}</div>
                      <div className="text-sm text-mute" style={{ marginBottom: 14 }}>{fmtDate(t.deadlineAt)}</div>
                    </>)}
                    {formErr && <div className="alert danger">{formErr}</div>}
                    <button className="btn primary" style={{ width: '100%', justifyContent: 'center' }} onClick={prepare}
                            disabled={busy === 'prepare'} data-prepare-bid="">
                      {busy === 'prepare' ? 'Opening…' : isAuction ? 'Place a bid' : 'Prepare my bid'}
                    </button>
                    {/* Sealed: the one rule a bidder must know before bidding. */}
                    {!isAuction && <p className="text-sm text-mute" style={{ marginTop: 10 }}>One bid only. It cannot be changed after you submit.</p>}
                  </div>
                )}

                {!d.myBid && !d.canBid && (
                  <div style={{ textAlign: 'center' }}>
                    <Icon name={t.accepting ? 'alert' : 'clock'} size={28} color="var(--text-mute)" />
                    <div style={{ fontWeight: 700, marginTop: 6 }}>
                      {t.accepting ? 'Outside your registered categories' : 'Bidding is closed'}
                    </div>
                    <div className="text-sm text-mute">
                      {t.accepting ? 'Only suppliers registered in this category can bid.' : `Closed ${fmtDate(t.deadlineAt)}`}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {confirming && t && lines && (
        <div role="dialog" aria-modal="true"
             style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 60 }}
             onClick={e => { if (e.target === e.currentTarget && !busy) setConfirming(false); }}>
          <div style={{ width: 620, maxWidth: "94vw", background: 'var(--surface)', borderRadius: 14, padding: 22, border: '1px solid var(--line)' }} data-confirm-bid="">
            <h3 style={{ fontSize: 18, fontWeight: 800, color: 'var(--navy)', marginBottom: 6 }}>{isAuction ? 'Place this bid?' : 'Submit your final bid?'}</h3>
            <p className="text-sm text-mute" style={{ marginBottom: 12 }}>{t.title} · {t.rfqNumber}</p>
            <div className="xl-wrap" style={{ marginBottom: 10, maxHeight: 260, overflowY: 'auto' }}>
              <table className="xl-sheet" data-confirm-lines="">
                <thead><tr><th>Item</th><th className="num">Qty</th><th className="num">Unit price</th><th className="num">Total</th></tr></thead>
                <tbody>
                  {lines.map(l => {
                    const q = effQty(l) as number;
                    return (
                      <tr key={l.lineNo} className={q === 0 ? 'skip' : ''}>
                        <td>{l.description}</td>
                        <td className="num">{q === 0 ? '—' : `${fmtNum(q)}${q < l.qty ? ` of ${fmtNum(l.qty)}` : ''}`}</td>
                        <td className="num">{q === 0 ? '—' : money(l.unitPrice, t.currency)}</td>
                        <td className="num">{q === 0 ? 'No bid' : money((l.unitPrice as number) * q, t.currency)}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot><tr><td colSpan={3}>Total</td><td className="num">{money(total, t.currency)}</td></tr></tfoot>
              </table>
            </div>
            <div className="text-sm" style={{ marginBottom: 12 }}>
              Delivery by <b>{longDate(terms.deliveryBy)}</b> ({plural(leadDays ?? 0, 'day')}) · warranty until <b>{longDate(terms.warrantyUntil)}</b> ({plural(warrantyMo ?? 0, 'month')}) · payment by <b>{longDate(terms.paymentBy)}</b> ({plural(payDays ?? 0, 'day')}){doc ? ` · document: ${doc.name}` : ' · no document attached'}
            </div>
            {!isAuction && <div className="alert warn"><div><b>This bid is final.</b> It cannot be changed or withdrawn.</div></div>}
            <div className="btn-row">
              <button className="btn primary" onClick={submit} disabled={busy === 'submit'} data-submit-bid="">
                {busy === 'submit' ? 'Submitting…' : isAuction ? 'Yes, place my bid' : 'Yes, submit my bid'}
              </button>
              <button className="btn ghost" onClick={() => setConfirming(false)} disabled={busy === 'submit'}>Go back</button>
            </div>
          </div>
        </div>
      )}
    </Shell>
  );
}
