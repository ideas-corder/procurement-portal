// `/tenders/:id` — one tender: its information and its bidders.
//
// Before the deadline bids are sealed by the API (who has bid shows, prices
// do not). After it, procurement approves ONE bidder and the tender is done.

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import Shell from '../../components/Shell';
import { api, uploadFile, downloadFile } from '../../lib/api';
import { useSession } from '../../lib/session';
import { TenderInfo } from '../../components/tenders/TenderInfo';
import { AuctionLivePanel, useLive } from '../../components/tenders/AuctionLive';
import { type Tender, Icon, StatusBadge, fmtDate, money, timeLeft } from '../../components/tenders/kit';

type Bid = {
  vendorId: string; vendorCode: string; vendorName: string; submitted: boolean;
  submittedAt: string | null; state: string | null; total: number | null; currency: string;
  leadTimeDays: number | null; warrantyMonths: number | null; paymentTerms: string | null;
  attachments: Array<{ id: string; name: string }>;
  // Per item (empty while sealed). offeredQty NULL = the full quantity.
  lines?: Array<{ lineNo: number; unitPrice: number | null; offeredQty: number | null; declined: boolean }>;
  approved: boolean; approvedAt: string | null; email: string | null;
};
type Detail = {
  tender: Tender & {
    sealed: boolean; direct: boolean; prId: string | null;
    approvedVendorId: string | null; approvedVendor: string | null; approvedAt: string | null;
    approvalNote: string | null; canApprove: boolean;
    approvals: Array<{ vendorId: string; vendorName: string; approvedAt: string; note: string | null }>;
  };
  bids: Bid[];
};

export default function TenderDetail() {
  const router = useRouter();
  const id = typeof router.query.id === 'string' ? router.query.id : '';
  const { session, ready } = useSession();
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Bid | null>(null);
  // The approval email, pre-written when the popup opens and editable.
  const [mailSubject, setMailSubject] = useState('');
  const [mailBody, setMailBody] = useState('');
  function openApprove(b: Bid) {
    if (!d) return;
    const t = d.tender;
    setErr(null);
    setMailSubject(`Your bid for ${t.title} (${t.rfqNumber}) is approved`);
    setMailBody(`Dear ${b.vendorName},\n\nYour bid for ${t.title} (${t.rfqNumber}) has been approved.\nWe will contact you within 48 hours for the next steps.\n\nRegards,\nPakBoxes Procurement`);
    setConfirm(b);
  }

  const load = () => api.get<Detail>(`/tenders/${id}`).then(r => { setD(r.data); setErr(null); }).catch(e => setErr(e.message));
  useEffect(() => {
    if (!ready) return;
    if (!session) { router.replace('/'); return; }
    if (id) load();
    if (router.query.published) setMsg('Tender published. It is live and suppliers can bid now.');
  }, [ready, session, id]);

  async function addDocs(files: FileList | null) {
    if (!files?.length) return;
    setBusy('upload'); setErr(null);
    try {
      for (const f of Array.from(files)) await uploadFile(`/tenders/${id}/documents`, f);
      setMsg(`${files.length} document(s) added to the tender.`);
      await load();
    } catch (e: any) { setErr(e.message); } finally { setBusy(null); }
  }
  async function removeDoc(docId: string) {
    setBusy(docId); setErr(null);
    try { await api.del(`/tenders/${id}/documents/${docId}`); await load(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(null); }
  }
  async function approve() {
    if (!confirm) return;
    setBusy('approve'); setErr(null);
    try {
      const r = await api.post<{ email: { to: string } }>(`/tenders/${id}/approve`, {
        vendorId: confirm.vendorId, emailSubject: mailSubject.trim(), emailBody: mailBody.trim(),
      });
      setMsg(`${confirm.vendorName} is approved. Email sent to ${r.data.email.to}.`);
      setConfirm(null);
      await load();
    } catch (e: any) { setErr(e.message); } finally { setBusy(null); }
  }

  // Live auction: the procurement live view (lowest bid, bidders, extensions),
  // reloading the page when the deadline moves or the auction closes.
  const isAuction = d?.tender.biddingMode === 'auction';
  const { live, offset } = useLive(isAuction && id ? `/tenders/${id}/live` : null, () => { load(); });

  if (!ready || !session) return null;
  const t = d?.tender;
  const isProcurement = session.user.role === 'procurement';
  const bidders = d?.bids.filter(b => b.submitted) ?? [];
  const sorted = [...bidders].sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity));
  const lowestId = t && !t.sealed && sorted[0]?.total !== null ? sorted[0]?.vendorId : undefined;
  const canApprove = Boolean(t?.canApprove && isProcurement);

  return (
    <Shell title={t?.title ?? 'Tender'} screenId="tenders" subtitle={t?.rfqNumber}>
      <p className="text-sm" style={{ marginBottom: 12 }}><Link href="/tenders">&larr; Tenders</Link></p>
      {msg && <div className="alert success" data-td-msg="">{msg}</div>}
      {err && <div className="alert danger">{err}</div>}
      {!d && !err && <div className="tp-empty">Loading…</div>}

      {d && t && (
        <>
          {/* Where the tender stands, in one line. */}
          {(t.approvals?.length ?? 0) > 0 ? (
            <div className="alert success" data-td-approved="">
              <Icon name="trophy" size={16} /> <b>Approved: {t.approvals.map(a => a.vendorName).join(', ')}</b>
              {canApprove && bidders.some(b => !b.approved) && <span className="text-sm"> · you can approve another bidder below</span>}
            </div>
          ) : t.accepting ? (
            <div className="alert info" data-td-stage="open">
              {isAuction
                ? <>Live auction in progress. Suppliers lower their bids until {fmtDate(t.deadlineAt)}; late bids add time. Bidder names stay hidden until it closes.</>
                : <>Live and open for bids. Bidding closes {fmtDate(t.deadlineAt)} ({timeLeft(t.deadlineAt)}). Bidder names and prices stay sealed until then.</>}
            </div>
          ) : t.direct ? (
            <div className="alert warning" data-td-stage="closed">
              Bidding has closed. {bidders.length ? 'Review the bids below and approve one supplier.' : 'No supplier submitted a bid.'}
            </div>
          ) : (
            <div className="alert info">This tender came from a purchase request and is decided through the comparative statement.</div>
          )}

          <div className="tp-detail">
            <TenderInfo t={t} docActions={t.accepting && isProcurement ? (docId) => (
              <button className="btn sm ghost" onClick={() => removeDoc(docId)} disabled={busy === docId}>Remove</button>
            ) : undefined}>
              {t.accepting && isProcurement && (
                <label className="tp-doc" style={{ cursor: 'pointer', borderStyle: 'dashed', marginTop: 8 }}>
                  <Icon name="upload" color="var(--accent)" />
                  <span className="text-sm">{busy === 'upload' ? 'Uploading…' : 'Add documents'}</span>
                  <input type="file" multiple style={{ display: 'none' }} onChange={e => addDocs(e.target.files)} />
                </label>
              )}
            </TenderInfo>

            <div className="tp-sticky">
              {isAuction && live && (
                <div style={{ marginBottom: 12 }}>
                  <AuctionLivePanel live={live} offset={offset} />
                  {live.extensions && live.extensions.length > 0 && (
                    <div className="card" style={{ marginTop: 10 }} data-td-extensions="">
                      <div className="card-b">
                        <div className="text-sm" style={{ fontWeight: 700, marginBottom: 6 }}>Deadline extensions</div>
                        {live.extensions.map(e => (
                          <div key={e.n} className="text-sm" style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '3px 0' }}>
                            <span>#{e.n} · {fmtDate(e.at)}</span>
                            <span className="text-mute">{fmtDate(e.from).split(', ').pop()} → <b>{fmtDate(e.to).split(', ').pop()}</b></span>
                          </div>
                        ))}
                        {live.originalDeadlineAt && <div className="text-sm text-mute" style={{ marginTop: 6 }}>Original deadline {fmtDate(live.originalDeadlineAt)}</div>}
                      </div>
                    </div>
                  )}
                </div>
              )}
              <div className="card">
                <div className="card-b">
                  <div className="text-sm text-mute">{t.accepting ? 'Bidding closes in' : 'Bidding closed'}</div>
                  <div className="tp-countdown">{t.accepting ? timeLeft(t.deadlineAt).replace(' left', '') : fmtDate(t.deadlineAt, false)}</div>
                  <div className="tp-facts" style={{ marginTop: 12 }}>
                    <div className="tp-fact"><div className="tp-fact-l">Status</div><div className="tp-fact-v">{t.approvedVendor ? 'Approved' : t.accepting ? 'Open' : 'Closed'}</div></div>
                    <div className="tp-fact"><div className="tp-fact-l">Bids</div><div className="tp-fact-v" data-td-bids="">{bidders.length}</div></div>
                    {!t.sealed && sorted[0]?.total != null && (
                      <div className="tp-fact"><div className="tp-fact-l">Lowest bid</div><div className="tp-fact-v">{money(sorted[0].total, t.currency)}</div></div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="card" style={{ marginTop: 16 }} data-td-bidders="">
            <div className="card-h">
              <h3>Bidders</h3>
              {t.sealed && <span className="pill info">Names and prices sealed until {fmtDate(t.deadlineAt)}</span>}
            </div>
            <div className="card-b" style={{ padding: 0 }}>
              {bidders.length === 0 ? (
                <div className="tp-empty" style={{ border: 0 }}>{t.accepting ? 'No bids yet.' : 'No supplier submitted a bid.'}</div>
              ) : (
                <table className="tp-table">
                  <thead><tr>
                    <th>Supplier</th><th style={{ textAlign: 'right' }}>Bid</th><th>Delivery</th><th>Warranty</th><th>Payment</th><th>Document</th><th />
                  </tr></thead>
                  <tbody>
                    {(t.sealed ? bidders : sorted).map(b => {
                      const won = b.approved;
                      return (
                        <tr key={b.vendorId} className={won || b.vendorId === lowestId ? 'best' : ''} data-td-bidder={b.vendorName}>
                          <td>
                            <b>{b.vendorName}</b>
                            <div className="text-sm text-mute">{b.vendorCode}{b.submittedAt ? ` · ${fmtDate(b.submittedAt)}` : ''}</div>
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            {b.total === null ? <span className="pill draft">Sealed</span> : <span className="tp-money">{money(b.total, b.currency)}</span>}
                            {b.vendorId === lowestId && <div className="text-sm" style={{ color: 'var(--success)', fontWeight: 700 }}>Lowest</div>}
                          </td>
                          <td>{b.leadTimeDays !== null ? `${b.leadTimeDays} days` : '—'}</td>
                          <td>{b.warrantyMonths !== null ? `${b.warrantyMonths} months` : '—'}</td>
                          <td>{b.paymentTerms ?? '—'}</td>
                          <td>
                            {b.attachments.length === 0 ? <span className="text-sm text-mute">{t.sealed ? 'Sealed' : '—'}</span> :
                              b.attachments.map(a => (
                                <button key={a.id} className="btn sm ghost" onClick={() => downloadFile(a.id, a.name)}>
                                  <Icon name="download" size={14} /> {a.name.replace(/^V-\d+__/, '')}
                                </button>
                              ))}
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            {won && <span data-td-approved-row={b.vendorName}><StatusBadge cls="won">Approved</StatusBadge></span>}
                            {canApprove && !won && (
                              <button className="btn sm primary" onClick={() => openApprove(b)} data-td-approve={b.vendorName}>
                                Approve
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          {/* Item-wise comparison: one row per item, one column group per bidder. */}
          {!t.sealed && sorted.length > 0 && sorted.some(b => (b.lines?.length ?? 0) > 0) && (
            <div className="card" style={{ marginTop: 16 }} data-td-compare="">
              <div className="card-h"><h3>Item-wise comparison</h3></div>
              <div className="card-b">
                <div className="xl-wrap">
                  <table className="xl-sheet">
                    <thead>
                      <tr>
                        <th className="rn" rowSpan={2}>#</th>
                        <th rowSpan={2}>Item</th>
                        <th className="num" rowSpan={2}>Required</th>
                        {sorted.map(b => <th key={b.vendorId} colSpan={3} style={{ textAlign: 'center' }}>{b.vendorName}</th>)}
                      </tr>
                      <tr>
                        {sorted.map(b => [
                          <th key={`${b.vendorId}q`} className="num">Qty</th>,
                          <th key={`${b.vendorId}p`} className="num">Unit price</th>,
                          <th key={`${b.vendorId}t`} className="num">Total</th>,
                        ])}
                      </tr>
                    </thead>
                    <tbody>
                      {t.lines.map((tl, i) => {
                        const cells = sorted.map(b => {
                          const l = b.lines?.find(x => x.lineNo === tl.lineNo);
                          const q = !l || l.declined ? 0 : (l.offeredQty ?? tl.quantity ?? 0);
                          return { b, l, q };
                        });
                        const prices = cells.filter(c => c.q > 0 && c.l?.unitPrice != null).map(c => c.l!.unitPrice as number);
                        const best = prices.length > 1 ? Math.min(...prices) : null;
                        return (
                          <tr key={tl.lineNo} data-td-compare-row={tl.lineNo}>
                            <td className="rn">{i + 1}</td>
                            <td>{tl.description}</td>
                            <td className="num">{tl.quantity ?? '—'} {tl.uom}</td>
                            {cells.map(({ b, l, q }) => q === 0 ? (
                              <td key={b.vendorId} colSpan={3} className="num text-mute">No bid</td>
                            ) : [
                              <td key={`${b.vendorId}q`} className="num" data-td-compare-qty={`${b.vendorName}|${tl.lineNo}`}>
                                {q}{tl.quantity != null && q < tl.quantity && <span className="pill warn" style={{ marginLeft: 6 }}>Partial</span>}
                              </td>,
                              <td key={`${b.vendorId}p`} className="num" style={best !== null && l!.unitPrice === best ? { background: '#F0FDF4', fontWeight: 700 } : undefined}>
                                {money(l!.unitPrice, b.currency)}
                              </td>,
                              <td key={`${b.vendorId}t`} className="num">{money((l!.unitPrice ?? 0) * q, b.currency)}</td>,
                            ])}
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr>
                        <td colSpan={3}>Total</td>
                        {sorted.map(b => <td key={b.vendorId} colSpan={3} className="num">{money(b.total, b.currency)}</td>)}
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {confirm && t && (
        <div role="dialog" aria-modal="true" data-td-confirm=""
             style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 60 }}
             onClick={e => { if (e.target === e.currentTarget && busy !== 'approve') setConfirm(null); }}>
          <div className="card" style={{ width: 560, maxWidth: '94vw' }}>
            <div className="card-h"><h3>Approve {confirm.vendorName}</h3><span className="meta">{money(confirm.total, confirm.currency)}</span></div>
            <div className="card-b">
              {err && <div className="alert danger">{err}</div>}
              <label className="field">
                <span className="lbl">To</span>
                <input type="text" value={confirm.email ?? 'No email on file'} readOnly data-td-mail-to="" />
              </label>
              <label className="field">
                <span className="lbl">Subject</span>
                <input type="text" value={mailSubject} maxLength={200} onChange={e => setMailSubject(e.target.value)} data-td-mail-subject="" />
              </label>
              <label className="field">
                <span className="lbl">Message</span>
                <textarea rows={9} value={mailBody} maxLength={2000} onChange={e => setMailBody(e.target.value)} data-td-mail-body="" />
              </label>
              <div className="btn-row">
                <button className="btn primary" onClick={approve}
                        disabled={busy === 'approve' || !confirm.email || !mailSubject.trim() || !mailBody.trim()} data-td-confirm-yes="">
                  {busy === 'approve' ? 'Sending…' : 'Send email & approve'}
                </button>
                <button className="btn" onClick={() => setConfirm(null)} disabled={busy === 'approve'}>Cancel</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </Shell>
  );
}
