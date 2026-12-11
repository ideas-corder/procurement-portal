// `/tenders/new` — procurement creates a tender. Publishing it makes it live at
// once: suppliers registered in the chosen category can see it and bid until
// the deadline. No request, no HOD.

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import Shell from '../../components/Shell';
import { api, uploadFile } from '../../lib/api';
import { useSession } from '../../lib/session';

type Category = { code: string; name: string; vendor_count?: number };
type Item = { description: string; quantity: string; uom: string };

const MIN_HOURS = 24;
function localInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function NewTender() {
  const router = useRouter();
  const { session, ready } = useSession();
  const [cats, setCats] = useState<Category[]>([]);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('');
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState<Item[]>([{ description: '', quantity: '1', uom: 'EA' }]);
  const [deadline, setDeadline] = useState(localInputValue(new Date(Date.now() + 7 * 86400e3)));
  const [budgetMin, setBudgetMin] = useState('');
  const [budgetMax, setBudgetMax] = useState('');
  const [deposit, setDeposit] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  // Live auction with auto-extend (2026-12-11). Sealed is the default.
  const [mode, setMode] = useState<'sealed' | 'auction'>('sealed');
  const [windowMin, setWindowMin] = useState('10');
  const [extendMin, setExtendMin] = useState('10');
  const [maxExt, setMaxExt] = useState('3');
  const [minDrop, setMinDrop] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!ready) return;
    if (!session) { router.replace('/'); return; }
    api.get<Category[]>('/lookups/categories').then(r => setCats(r.data as Category[])).catch(e => setErr(e.message));
  }, [ready, session]);

  if (!ready || !session) return null;
  if (session.user.role !== 'procurement') {
    return <Shell title="Create tender" screenId="tenders"><div className="card"><div className="card-b">Only Procurement can create a tender.</div></div></Shell>;
  }

  const deadlineMs = deadline ? new Date(deadline).getTime() : NaN;
  const tooSoon = !Number.isFinite(deadlineMs) || deadlineMs < Date.now() + MIN_HOURS * 3600e3;
  const n = (v: string) => (v.trim() === '' ? undefined : Number(v));
  const budgetBad = n(budgetMin) !== undefined && n(budgetMax) !== undefined && (n(budgetMin) as number) > (n(budgetMax) as number);
  const itemsOk = items.every(i => i.description.trim() && Number(i.quantity) > 0);
  const whole = (v: string, lo: number, hi: number) => Number.isInteger(Number(v)) && v.trim() !== '' && Number(v) >= lo && Number(v) <= hi;
  const auctionErr = mode !== 'auction' ? null
    : !whole(windowMin, 1, 1440) ? 'The trigger window must be 1–1440 minutes.'
    : !whole(extendMin, 1, 1440) ? 'The extension must be 1–1440 minutes.'
    : !whole(maxExt, 0, 50) ? 'Maximum extensions must be 0–50.'
    : minDrop.trim() !== '' && !(Number(minDrop) >= 0 && Number(minDrop) <= 50) ? 'The minimum drop must be 0–50 %.' : null;
  const canPublish = title.trim().length >= 3 && category && itemsOk && !tooSoon && !budgetBad && !auctionErr && !busy;

  const setItem = (i: number, patch: Partial<Item>) => setItems(items.map((x, k) => (k === i ? { ...x, ...patch } : x)));

  async function publish() {
    setBusy(true); setErr(null);
    try {
      const r = await api.post<any>('/tenders', {
        title: title.trim(),
        category,
        notes: notes.trim() || undefined,
        deadlineAt: new Date(deadline).toISOString(),
        items: items.map(i => ({ description: i.description.trim(), quantity: Number(i.quantity), uom: i.uom.trim() || 'EA', category })),
        budgetMin: n(budgetMin), budgetMax: n(budgetMax), securityDeposit: n(deposit),
        biddingMode: mode,
        ...(mode === 'auction' ? { auction: {
          windowMinutes: Number(windowMin), extendByMinutes: Number(extendMin), maxExtensions: Number(maxExt),
          ...(minDrop.trim() !== '' ? { minDecrementPct: Number(minDrop) } : {}),
        } } : {}),
      });
      const id = r.data.id;
      for (const f of files) {
        try { await uploadFile(`/tenders/${id}/documents`, f); } catch { /* can be added again on the tender page */ }
      }
      router.push(`/tenders/${id}?published=1`);
    } catch (e: any) {
      setErr(e.message || 'Could not publish the tender.');
      setBusy(false);
    }
  }

  return (
    <Shell title="Create tender" screenId="tenders" subtitle="The tender goes live as soon as you publish it">
      <p className="text-sm" style={{ marginBottom: 12 }}><Link href="/tenders">&larr; Tenders</Link></p>
      {err && <div className="alert danger">{err}</div>}

      <div className="card" style={{ maxWidth: 820 }} data-new-tender="">
        <div className="card-b">
          <label className="field">
            <span className="lbl">Title *</span>
            <input type="text" value={title} maxLength={200} onChange={e => setTitle(e.target.value)}
                   placeholder="e.g. 20 laptops for the Karachi office" data-nt-title="" />
          </label>

          <label className="field">
            <span className="lbl">Category *</span>
            <select value={category} onChange={e => setCategory(e.target.value)} data-nt-category="">
              <option value="">Choose a category</option>
              {cats.map(c => (
                <option key={c.code} value={c.code}>
                  {c.name}{c.vendor_count !== undefined ? ` (${c.vendor_count} supplier${c.vendor_count === 1 ? '' : 's'})` : ''}
                </option>
              ))}
            </select>
            <span className="text-sm text-mute">Suppliers registered in this category can see and bid on the tender.</span>
          </label>

          <label className="field">
            <span className="lbl">Description and terms</span>
            <textarea value={notes} rows={4} maxLength={4000} onChange={e => setNotes(e.target.value)}
                      placeholder="e.g. Delivery to the Karachi plant within 14 days. Prices inclusive of GST." data-nt-notes="" />
          </label>

          <div className="lbl" style={{ fontWeight: 700, marginBottom: 6 }}>Items *</div>
          <table className="tp-table" style={{ marginBottom: 8 }}>
            <thead><tr><th>#</th><th>Description</th><th style={{ width: 110 }}>Quantity</th><th style={{ width: 90 }}>Unit</th><th /></tr></thead>
            <tbody>
              {items.map((it, i) => (
                <tr key={i}>
                  <td>{i + 1}</td>
                  <td><input type="text" value={it.description} onChange={e => setItem(i, { description: e.target.value })}
                             placeholder="Item description" style={{ width: '100%' }} data-nt-item-desc={i} /></td>
                  <td><input type="number" min={1} value={it.quantity} onChange={e => setItem(i, { quantity: e.target.value })}
                             style={{ width: '100%' }} data-nt-item-qty={i} /></td>
                  <td><input type="text" value={it.uom} onChange={e => setItem(i, { uom: e.target.value })} style={{ width: '100%' }} /></td>
                  <td>{items.length > 1 && <button type="button" className="btn sm ghost" onClick={() => setItems(items.filter((_, k) => k !== i))}>Remove</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <button type="button" className="btn sm" style={{ marginBottom: 16 }}
                  onClick={() => setItems([...items, { description: '', quantity: '1', uom: 'EA' }])} data-nt-add-item="">+ Add item</button>

          <label className="field">
            <span className="lbl">Bidding closes at *</span>
            <input type="datetime-local" value={deadline} min={localInputValue(new Date(Date.now() + MIN_HOURS * 3600e3 + 60e3))}
                   onChange={e => setDeadline(e.target.value)} data-nt-deadline="" />
            {tooSoon && <span className="text-sm" style={{ color: 'var(--danger)' }}>Must be at least {MIN_HOURS} hours from now.</span>}
          </label>

          <div className="lbl" style={{ fontWeight: 700, marginBottom: 6 }}>Bidding type</div>
          <div className="nt-modes" data-nt-mode="">
            <button type="button" className={`nt-mode${mode === 'sealed' ? ' on' : ''}`} onClick={() => setMode('sealed')} data-nt-mode-sealed="">
              <b>Sealed bid</b>
              <span>One final bid per supplier. Nobody sees prices or names until the deadline.</span>
            </button>
            <button type="button" className={`nt-mode${mode === 'auction' ? ' on' : ''}`} onClick={() => setMode('auction')} data-nt-mode-auction="">
              <b>Live auction</b>
              <span>Suppliers lower their bids until the deadline and see the lowest price (never names). Late bids add time.</span>
            </button>
          </div>
          {mode === 'auction' && (
            <div className="nt-auction" data-nt-auction="">
              <div className="field-row">
                <label className="field">
                  <span className="lbl">A bid in the last … minutes</span>
                  <input type="number" min={1} max={1440} value={windowMin} onChange={e => setWindowMin(e.target.value)} data-nt-window="" />
                </label>
                <label className="field">
                  <span className="lbl">adds … minutes</span>
                  <select value={['5', '10', '15', '30', '60'].includes(extendMin) ? extendMin : 'custom'}
                          onChange={e => setExtendMin(e.target.value === 'custom' ? '20' : e.target.value)} data-nt-extend="">
                    {['5', '10', '15', '30', '60'].map(v => <option key={v} value={v}>{v} minutes</option>)}
                    <option value="custom">Custom…</option>
                  </select>
                  {!['5', '10', '15', '30', '60'].includes(extendMin) && (
                    <input type="number" min={1} max={1440} value={extendMin} onChange={e => setExtendMin(e.target.value)} style={{ marginTop: 6 }} />
                  )}
                </label>
                <label className="field">
                  <span className="lbl">at most … times</span>
                  <input type="number" min={0} max={50} value={maxExt} onChange={e => setMaxExt(e.target.value)} data-nt-max="" />
                </label>
                <label className="field">
                  <span className="lbl">Minimum drop per bid (optional)</span>
                  <input type="number" min={0} max={50} step="0.1" value={minDrop} onChange={e => setMinDrop(e.target.value)} placeholder="%" data-nt-drop="" />
                </label>
              </div>
              {auctionErr
                ? <div className="text-sm" style={{ color: 'var(--danger)' }}>{auctionErr}</div>
                : <div className="text-sm text-mute" data-nt-auction-example="">
                    Example: deadline {deadline ? new Date(deadline).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '—'}.
                    A bid in the last {windowMin} min moves it {extendMin} min later, up to {maxExt} time{Number(maxExt) === 1 ? '' : 's'}
                    {Number(maxExt) > 0 && deadline ? ` (latest possible close: ${new Date(new Date(deadline).getTime() + Number(extendMin) * Number(maxExt) * 60000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })})` : ''}.
                  </div>}
            </div>
          )}

          <div className="field-row">
            <label className="field">
              <span className="lbl">Minimum budget (optional)</span>
              <input type="number" min={0} value={budgetMin} onChange={e => setBudgetMin(e.target.value)} placeholder="PKR" data-nt-budget-min="" />
            </label>
            <label className="field">
              <span className="lbl">Maximum budget (optional)</span>
              <input type="number" min={0} value={budgetMax} onChange={e => setBudgetMax(e.target.value)} placeholder="PKR" data-nt-budget-max="" />
            </label>
            <label className="field">
              <span className="lbl">Security deposit (optional)</span>
              <input type="number" min={0} value={deposit} onChange={e => setDeposit(e.target.value)} placeholder="PKR" />
            </label>
          </div>
          {budgetBad && <div className="text-sm" style={{ color: 'var(--danger)', marginBottom: 10 }}>The minimum cannot be above the maximum.</div>}
          <div className="text-sm text-mute" style={{ marginBottom: 12 }}>Leave the budget empty to keep it off the tender. Suppliers will not see a budget.</div>

          <label className="field">
            <span className="lbl">Documents (optional)</span>
            <input type="file" multiple onChange={e => setFiles(Array.from(e.target.files ?? []))} />
            <span className="text-sm text-mute">Specifications or drawings. They are public with the tender.</span>
          </label>

          <div className="btn-row">
            <button className="btn primary" onClick={publish} disabled={!canPublish} data-nt-publish="">
              {busy ? 'Publishing…' : 'Publish tender'}
            </button>
            <Link href="/tenders" className="btn">Cancel</Link>
          </div>
        </div>
      </div>
    </Shell>
  );
}
