// `/open-tenders` — the public tender board. No login.
//
// Anyone can browse every open tender, its items and documents. To bid, a
// company registers on the onboarding form, is approved, and signs in to its
// supplier dashboard.
//
// Layout (redesign 2026-12-11): full width; a solid navy band with the
// headline numbers; a filter panel on the left (search, status, closing,
// posted, category, budget – each option shows how many tenders it leaves);
// results on the right with sorting and the cards / table switch.

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/router';
import { api } from '../../lib/api';
import PublicFrame, { ONBOARDING_URL } from '../../components/tenders/PublicFrame';
import {
  type Tender, TenderCard, EmptyState, EMPTY_FILTER, applyFilter, categoriesOf, Icon,
  LayoutSwitch, TenderTable, useLayout, useSaved, type TenderFilter,
  type TenderSort, SORT_LABELS, sortTenders,
} from '../../components/tenders/kit';

type Board = { tenders: Tender[]; stats: { open: number; closingSoon: number; suppliers: number } };

const CLOSING: Array<[TenderFilter['closing'], string]> = [['any', 'Any time'], ['24h', 'Within 24 hours'], ['3d', 'Within 3 days'], ['7d', 'Within 7 days']];
const POSTED: Array<[NonNullable<TenderFilter['posted']>, string]> = [['any', 'Any time'], ['1d', 'Last 24 hours'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days']];

export default function OpenTenders() {
  const router = useRouter();
  const [status, setStatus] = useSaved<'open' | 'closed'>('tp:public:status', 'open');
  const [data, setData] = useState<Board | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setF] = useSaved<TenderFilter>('tp:public:filter', EMPTY_FILTER);
  const f: TenderFilter = { ...EMPTY_FILTER, ...saved };   // filters saved before "posted" existed
  const [sort, setSort] = useSaved<TenderSort>('tp:public:sort', 'ending');
  const [layout, setLayout] = useLayout();

  useEffect(() => {
    setData(null);
    api.get<Board>(`/public/tenders?status=${status}`)
      .then(r => { setData(r.data); setErr(null); })
      .catch(e => setErr(e.message));
  }, [status]);

  const all = data?.tenders ?? [];
  const list = useMemo(() => sortTenders(applyFilter(all, f), sort), [all, f, sort]);
  const cats = useMemo(() => categoriesOf(all), [all]);
  // How many tenders each option would leave, with every OTHER filter applied.
  const count = (patch: Partial<TenderFilter>) => applyFilter(all, { ...f, ...patch }).length;
  const active = f.q || f.category || f.closing !== 'any' || f.budgetMax || (f.posted && f.posted !== 'any');

  const chips: Array<[string, () => void]> = [];
  if (f.q) chips.push([`“${f.q}”`, () => setF({ ...f, q: '' })]);
  if (f.category) chips.push([cats.find(c => c.code === f.category)?.name ?? f.category, () => setF({ ...f, category: '' })]);
  if (f.closing !== 'any') chips.push([`Closing ${CLOSING.find(c => c[0] === f.closing)?.[1].toLowerCase()}`, () => setF({ ...f, closing: 'any' })]);
  if (f.posted && f.posted !== 'any') chips.push([`Posted ${POSTED.find(c => c[0] === f.posted)?.[1].toLowerCase()}`, () => setF({ ...f, posted: 'any' })]);
  if (f.budgetMax) chips.push([`Budget up to ${Number(f.budgetMax).toLocaleString('en-PK')}`, () => setF({ ...f, budgetMax: '' })]);

  return (
    <PublicFrame bleed>
      <section className="pb-hero">
        <div className="pb-hero-text">
          <span className="pb-eyebrow">PakBoxes procurement</span>
          <h1>Open tenders</h1>
          <p>
            See what we are buying, download the documents and send your best offer before the deadline.
            Bids are sealed: no supplier sees another&apos;s price.
          </p>
          <div className="pb-hero-actions">
            <a href={ONBOARDING_URL} className="pb-btn pb-btn-amber">Register as a supplier</a>
            <a href="/?next=%2Fsupplier%2Ftenders" className="pb-btn pb-btn-ghost">Already registered? Sign in</a>
          </div>
        </div>
        <div className="pb-tiles">
          <div className="pb-tile pb-green" data-stat="open"><span className="pb-tile-n">{data?.stats.open ?? '–'}</span><span>Open tenders</span></div>
          <div className="pb-tile pb-amber" data-stat="soon"><span className="pb-tile-n">{data?.stats.closingSoon ?? '–'}</span><span>Closing in 3 days</span></div>
          <div className="pb-tile pb-blue" data-stat="suppliers"><span className="pb-tile-n">{data?.stats.suppliers ?? '–'}</span><span>Registered suppliers</span></div>
        </div>
      </section>

      <div className="pb-body">
        <aside className="pb-filters" data-tender-filters="">
          <div className="pb-search">
            <Icon name="search" size={16} />
            <input type="text" placeholder="Search title, item or reference" value={f.q}
                   onChange={e => setF({ ...f, q: e.target.value })} data-filter-q="" />
          </div>

          <div className="pb-group">
            <div className="pb-group-h">Status</div>
            <div className="pb-seg">
              <button type="button" className={status === 'open' ? 'on' : ''} onClick={() => setStatus('open')} data-public-status="open">Open</button>
              <button type="button" className={status === 'closed' ? 'on' : ''} onClick={() => setStatus('closed')} data-public-status="closed">Closed</button>
            </div>
          </div>

          {status === 'open' && (
            <div className="pb-group" data-filter-closing="">
              <div className="pb-group-h">Ending</div>
              {CLOSING.map(([v, label]) => (
                <button type="button" key={v} className={`pb-opt${f.closing === v ? ' on' : ''}`} onClick={() => setF({ ...f, closing: v })} data-closing={v}>
                  <span>{label}</span><span className="pb-n">{count({ closing: v })}</span>
                </button>
              ))}
            </div>
          )}

          <div className="pb-group" data-filter-posted="">
            <div className="pb-group-h">Posted</div>
            {POSTED.map(([v, label]) => (
              <button type="button" key={v} className={`pb-opt${(f.posted ?? 'any') === v ? ' on' : ''}`} onClick={() => setF({ ...f, posted: v })} data-posted={v}>
                <span>{label}</span><span className="pb-n">{count({ posted: v })}</span>
              </button>
            ))}
          </div>

          {cats.length > 0 && (
            <div className="pb-group" data-filter-category="">
              <div className="pb-group-h">Category</div>
              <button type="button" className={`pb-opt${!f.category ? ' on' : ''}`} onClick={() => setF({ ...f, category: '' })}>
                <span>All categories</span><span className="pb-n">{count({ category: '' })}</span>
              </button>
              {cats.map(c => (
                <button type="button" key={c.code} className={`pb-opt${f.category === c.code ? ' on' : ''}`} onClick={() => setF({ ...f, category: c.code })} data-category={c.code}>
                  <span>{c.name}</span><span className="pb-n">{count({ category: c.code })}</span>
                </button>
              ))}
            </div>
          )}

          <div className="pb-group">
            <div className="pb-group-h">Budget up to (PKR)</div>
            <input type="number" min={0} placeholder="Any budget" value={f.budgetMax}
                   onChange={e => setF({ ...f, budgetMax: e.target.value })} data-filter-budget="" />
          </div>

          {active && <button type="button" className="pb-clear" onClick={() => setF(EMPTY_FILTER)}>Clear all filters</button>}
        </aside>

        <main className="pb-results">
          <div className="pb-toolbar">
            <div className="pb-count">
              <b>{data ? list.length : '–'}</b> {status === 'open' ? 'open' : 'closed'} tender{list.length === 1 ? '' : 's'}
              {chips.map(([label, clear]) => (
                <button type="button" key={label} className="pb-chip" onClick={clear} title="Remove this filter">{label} <span aria-hidden>×</span></button>
              ))}
            </div>
            <div className="pb-toolbar-right">
              <label className="pb-sort">
                <span>Sort</span>
                <select value={sort} onChange={e => setSort(e.target.value as TenderSort)} data-sort="">
                  {(Object.keys(SORT_LABELS) as TenderSort[]).map(k => (
                    <option key={k} value={k}>{k === 'ending' && status === 'closed' ? 'Recently closed' : SORT_LABELS[k]}</option>
                  ))}
                </select>
              </label>
              <LayoutSwitch layout={layout} set={setLayout} />
            </div>
          </div>

          {err && <div className="alert danger">{err}</div>}
          {!data && !err && <div className="tp-empty">Loading tenders…</div>}
          {data && list.length === 0 && (
            <EmptyState title={all.length ? 'No tender matches these filters' : status === 'open' ? 'No open tenders right now' : 'No closed tenders yet'}>
              {all.length ? 'Remove a filter on the left to see more.' : 'New tenders appear here as soon as they are published.'}
            </EmptyState>
          )}
          {data && list.length > 0 && layout === 'table' && (
            <div data-public-tenders="" data-public-table="">
              <TenderTable rows={list} tenderOf={t => t} onOpen={t => router.push(`/open-tenders/${t.id}`)}
                extra={[
                  { head: 'Items', align: 'right', cell: t => t.lines.length },
                  { head: '', align: 'right', cell: () => <span className="btn sm">View tender</span> },
                ]} />
            </div>
          )}
          {data && list.length > 0 && layout === 'cards' && (
            <div className="pb-grid" data-public-tenders="">
              {list.map(t => (
                <TenderCard key={t.id} t={t} onOpen={() => router.push(`/open-tenders/${t.id}`)}
                            footerRight={<span className="pb-view">View tender →</span>} />
              ))}
            </div>
          )}
        </main>
      </div>

      <section className="pb-steps">
        <h2>How to bid</h2>
        <div className="pb-steps-row">
          {[
            ['Register', 'Fill in the supplier form with your company, NTN and the categories you supply.'],
            ['Get approved', 'Our procurement team reviews your application and sends you a sign-in link.'],
            ['Bid', 'Sign in, open a tender in your category, attach your quotation and submit before the deadline.'],
          ].map(([h, p], i) => (
            <div className="pb-step" key={h}>
              <div className="pb-step-n">{i + 1}</div>
              <div><div className="pb-step-h">{h}</div><div className="pb-step-p">{p}</div></div>
            </div>
          ))}
        </div>
      </section>
    </PublicFrame>
  );
}
