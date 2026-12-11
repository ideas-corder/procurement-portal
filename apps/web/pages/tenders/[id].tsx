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
};
type Detail = {
  tender: Tender & {
    sealed: boolean; direct: boolean; prId: string | null;
    approvedVendorId: string | null; approvedVendor: string | null; approvedAt: string | null;
    approvalNote: string | null; canApprove: boolean;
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
  const [note, setNote] = useState('');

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
      await api.post(`/tenders/${id}/approve`, { vendorId: confirm.vendorId, note: note.trim() || undefined });
      setMsg(`${confirm.vendorName} is approved. The tender is complete.`);
      setConfirm(null); setNote('');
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
          {t.approvedVendor ? (
            <div className="alert success" data-td-approved="">
              <Icon name="trophy" size={16} /> <b>Approved: {t.approvedVendor}</b>
              {t.approvedAt && <> on {fmtDate(t.approvedAt)}</>}
              {t.approvalNote && <div className="text-sm" style={{ marginTop: 4 }}>Note: {t.approvalNote}</div>}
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
                      const won = t.approvedVendorId === b.vendorId;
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
                            {won && <StatusBadge cls="won">Approved</StatusBadge>}
                            {t.approvedVendorId && !won && <span className="text-sm text-mute">Not selected</span>}
                            {canApprove && (
                              <button className="btn sm primary" onClick={() => { setErr(null); setConfirm(b); }} data-td-approve={b.vendorName}>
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
        </>
      )}

      {confirm && t && (
        <div role="dialog" aria-modal="true" data-td-confirm=""
             style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 60 }}
             onClick={e => { if (e.target === e.currentTarget && busy !== 'approve') setConfirm(null); }}>
          <div className="card" style={{ width: 480, maxWidth: '94vw' }}>
            <div className="card-h"><h3>Approve {confirm.vendorName}?</h3></div>
            <div className="card-b">
              <p style={{ marginBottom: 10 }}>
                Bid: <b>{money(confirm.total, confirm.currency)}</b>. This closes the tender. The other bidders are marked not selected. It cannot be undone.
              </p>
              <label className="field">
                <span className="lbl">Note (optional)</span>
                <input type="text" value={note} maxLength={1000} onChange={e => setNote(e.target.value)} placeholder="e.g. Lowest price, meets the specification" />
              </label>
              <div className="btn-row">
                <button className="btn primary" onClick={approve} disabled={busy === 'approve'} data-td-confirm-yes="">
                  {busy === 'approve' ? 'Approving…' : 'Approve'}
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
