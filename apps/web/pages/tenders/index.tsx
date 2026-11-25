// `/tenders` — Tenders (procurement, CS).
//
// The simple tender flow, on its own: procurement creates a tender and it is
// live at once (/tenders/new), suppliers bid, and after the deadline
// procurement approves one supplier on the tender page. Nothing else.

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import Shell from '../../components/Shell';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
import {
  type Tender, TenderCard, StatTile, EmptyState, FilterBar, EMPTY_FILTER, applyFilter, categoriesOf,
  StatusBadge, money, Icon, statusOf, fmtDate, timeLeft,
} from '../../components/tenders/kit';

type ManagedTender = Tender & {
  biddersJoined: number; bids: number; lowestBid: number | null; awardedTo: string | null; direct: boolean;
};
type Overview = { tenders: ManagedTender[] };
type View = 'open' | 'closed' | 'approved' | 'all';

export default function Tenders() {
  const router = useRouter();
  const { session, ready } = useSession();
  const [data, setData] = useState<Overview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [f, setF] = useState(EMPTY_FILTER);
  const q = String(router.query.view ?? '');
  const view: View = (['open', 'closed', 'approved', 'all'] as View[]).includes(q as View) ? q as View : 'open';
  const layout: 'cards' | 'table' = router.query.layout === 'table' ? 'table' : 'cards';
  const setView = (v: View) => router.replace({ pathname: router.pathname, query: { ...router.query, view: v } }, undefined, { shallow: true });
  const setLayout = (l: 'cards' | 'table') => router.replace({ pathname: router.pathname, query: { ...router.query, layout: l } }, undefined, { shallow: true });

  useEffect(() => {
    if (!ready) return;
    if (!session) { router.replace('/'); return; }
    api.get<Overview>('/tenders/overview').then(r => { setData(r.data); setErr(null); }).catch(e => setErr(e.message));
  }, [ready, session]);

  const groups = useMemo(() => {
    const t = data?.tenders ?? [];
    const approved = (x: ManagedTender) => x.status === 'Awarded' || Boolean(x.awardedTo);
    return {
      open: t.filter(x => x.accepting),
      closed: t.filter(x => !x.accepting && !approved(x)),
      approved: t.filter(x => !x.accepting && approved(x)),
      all: t,
    };
  }, [data]);
  const list = groups[view];
  const shown = useMemo(() => applyFilter(list, f), [list, f]);
  const cats = useMemo(() => categoriesOf(data?.tenders ?? []), [data]);

  if (!ready || !session) return null;
  const role = session.user.role;
  const allowed = ['procurement', 'cs', 'admin'].includes(role);

  return (
    <Shell title="Tenders" screenId="tenders" subtitle="Create a tender, collect bids, approve one supplier">
      {!allowed && <div className="card"><div className="card-b">Tenders are managed by Procurement.</div></div>}
      {allowed && (
        <>
          {err && <div className="alert danger">{err}</div>}

          <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 10, marginBottom: 12 }}>
            {/* Cards or table; the choice is kept in the URL. */}
            <div role="group" aria-label="Layout" style={{ display: 'inline-flex', border: '1px solid var(--line, #E2E8F0)', borderRadius: 8, overflow: 'hidden' }}>
              {(['cards', 'table'] as const).map(l => (
                <button key={l} type="button" onClick={() => setLayout(l)} aria-pressed={layout === l} data-layout={l}
                        className={`btn sm${layout === l ? ' primary' : ' ghost'}`} style={{ borderRadius: 0, border: 0 }}>
                  {l === 'cards' ? 'Cards' : 'Table'}
                </button>
              ))}
            </div>
            {role === 'procurement' && (
              <Link href="/tenders/new" className="btn primary" data-create-tender="">+ Create tender</Link>
            )}
          </div>

          <div className="tp-stats">
            <StatTile icon="clock" tone={['#DCFCE7', '#15803D']} n={data ? groups.open.length : '–'} label="Open for bids" active={view === 'open'} onClick={() => setView('open')} testId="open" />
            <StatTile icon="alert" tone={['#FEF3C7', '#B45309']} n={data ? groups.closed.length : '–'} label="Closed, choose a supplier" active={view === 'closed'} onClick={() => setView('closed')} testId="closed" />
            <StatTile icon="trophy" tone={['#EDE9FE', '#6D28D9']} n={data ? groups.approved.length : '–'} label="Approved" active={view === 'approved'} onClick={() => setView('approved')} testId="approved" />
            <StatTile icon="doc" tone={['#E0F2FE', '#0369A1']} n={data ? groups.all.length : '–'} label="All tenders" active={view === 'all'} onClick={() => setView('all')} testId="all" />
          </div>

          {!data && !err && <div className="tp-empty">Loading tenders…</div>}

          {data && (
            <>
              <FilterBar f={f} set={setF} categories={cats} />
              {shown.length === 0 ? (
                <EmptyState title={list.length ? 'No tender matches these filters' : 'No tenders here yet'}>
                  {view === 'open' && role === 'procurement' && list.length === 0 && <Link href="/tenders/new">Create the first tender</Link>}
                </EmptyState>
              ) : layout === 'table' ? (
                <div className="card" data-tm-list={view} data-tm-table="">
                  <div className="card-b" style={{ padding: 0, overflowX: 'auto' }}>
                    <table className="tp-table">
                      <thead><tr>
                        <th>Reference</th><th>Title</th><th>Category</th><th>Status</th><th>Deadline</th>
                        <th style={{ textAlign: 'right' }}>Bids</th><th style={{ textAlign: 'right' }}>Lowest bid</th><th>Approved supplier</th>
                      </tr></thead>
                      <tbody>
                        {shown.map(t => {
                          const st = statusOf(t);
                          return (
                            <tr key={t.id} onClick={() => router.push(`/tenders/${t.id}`)} style={{ cursor: 'pointer' }} data-tm-row={t.rfqNumber}>
                              <td className="mono text-sm">{t.rfqNumber}</td>
                              <td><b>{t.title}</b></td>
                              <td className="text-sm">{t.categoryNames.join(', ') || '—'}</td>
                              <td><StatusBadge cls={st.key}>{t.awardedTo ? 'Approved' : st.label}</StatusBadge></td>
                              <td className="text-sm">
                                {fmtDate(t.deadlineAt)}
                                {t.accepting && <div className="text-mute">{timeLeft(t.deadlineAt)}</div>}
                              </td>
                              <td style={{ textAlign: 'right' }}>{t.bids}{t.accepting && t.bids > 0 && <div className="text-sm text-mute">sealed</div>}</td>
                              <td style={{ textAlign: 'right' }}>{t.lowestBid !== null ? <span className="tp-money">{money(t.lowestBid, t.currency)}</span> : '—'}</td>
                              <td>{t.awardedTo ?? '—'}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <div className="tp-grid" data-tm-list={view}>
                  {shown.map(t => (
                    <TenderCard key={t.id} t={t} onOpen={() => router.push(`/tenders/${t.id}`)}
                      badge={t.awardedTo ? <StatusBadge cls="awarded">Approved</StatusBadge> : undefined}
                      footerRight={
                        <span className="text-sm">
                          <b>{t.bids}</b> bid{t.bids === 1 ? '' : 's'}
                          {t.lowestBid !== null && <> · lowest <b className="tp-money">{money(t.lowestBid, t.currency)}</b></>}
                          {t.accepting && t.bids > 0 && <> · <span className="text-mute">sealed</span></>}
                        </span>
                      }>
                      {t.awardedTo && <div className="text-sm"><Icon name="trophy" size={13} color="#6D28D9" /> Approved: <b>{t.awardedTo}</b></div>}
                    </TenderCard>
                  ))}
                </div>
              )}
            </>
          )}
        </>
      )}
    </Shell>
  );
}
