// Live auction panel (2026-12-11): polls the live view every 5 s and counts
// down by the SERVER's clock. Used on the supplier tender page (with "my bid"
// and position) and on procurement's tender page.

import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { money } from './kit';

export type Live = {
  serverNow: string; accepting: boolean; deadlineAt: string; originalDeadlineAt: string | null; currency: string;
  biddingMode: 'sealed' | 'auction'; bidders: number; lowestTotal: number | null;
  /** Staff get the extension rules; bidders get only minDecrementPct (they must not know the deadline can move). */
  auction: { windowMinutes?: number; extendByMinutes?: number; maxExtensions?: number; extensionsUsed?: number; minDecrementPct: number | null } | null;
  me?: { total: number; rank: number | null } | null;
  extensions?: Array<{ n: number; from: string; to: string; at: string }>;
};

const POLL_MS = 5000;

/** Polls the live view. `onEvent` fires when the deadline moves or bidding closes. */
export function useLive(path: string | null, onEvent?: (kind: 'extended' | 'closed', live: Live) => void) {
  const [live, setLive] = useState<Live | null>(null);
  const [offset, setOffset] = useState(0);            // server clock minus this browser's clock
  const prev = useRef<Live | null>(null);
  const cb = useRef(onEvent); cb.current = onEvent;

  useEffect(() => {
    if (!path) return;
    let stop = false;
    const tick = async () => {
      try {
        const t0 = Date.now();
        const { data } = await api.get<Live>(path);
        if (stop) return;
        const rtt = Date.now() - t0;
        setOffset(new Date(data.serverNow).getTime() + rtt / 2 - Date.now());
        const p = prev.current;
        if (p && p.deadlineAt !== data.deadlineAt && new Date(data.deadlineAt) > new Date(p.deadlineAt)) cb.current?.('extended', data);
        if (p && p.accepting && !data.accepting) cb.current?.('closed', data);
        prev.current = data;
        setLive(data);
      } catch { /* keep the last view; the next tick retries */ }
    };
    tick();
    const h = setInterval(tick, POLL_MS);
    return () => { stop = true; clearInterval(h); };
  }, [path]);

  return { live, offset };
}

/** "02:14:09" / "3d 04:10:00", by the server clock. */
function useCountdown(deadline: string | null, offset: number) {
  const [now, setNow] = useState(() => Date.now() + offset);
  useEffect(() => {
    const h = setInterval(() => setNow(Date.now() + offset), 1000);
    setNow(Date.now() + offset);
    return () => clearInterval(h);
  }, [offset]);
  if (!deadline) return { text: '—', ms: 0 };
  const ms = Math.max(0, new Date(deadline).getTime() - now);
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return { text: `${d ? `${d}d ` : ''}${pad(h)}:${pad(m)}:${pad(sec)}`, ms };
}

export function AuctionLivePanel({ live, offset, banner }: { live: Live; offset: number; banner?: string | null }) {
  const { text, ms } = useCountdown(live.accepting ? live.deadlineAt : null, offset);
  const a = live.auction;
  // Only staff payloads carry the extension rules. A bidder sees the timer and
  // nothing that hints the deadline can move: no "extended", no banner, no rules.
  const staff = !!a && typeof a.maxExtensions === 'number';
  const inWindow = staff && live.accepting && ms <= (a!.windowMinutes ?? 0) * 60000;
  const me = live.me;
  return (
    <div className="al-panel" data-auction-live="">
      <div className="al-head">
        <span className="al-tag">Live auction</span>
        {staff && <span className="al-ext" data-auction-ext="">Extended {a!.extensionsUsed ?? 0} of {a!.maxExtensions}</span>}
      </div>
      {staff && banner && <div className="al-banner" data-auction-banner="">{banner}</div>}
      <div className={`al-clock${inWindow ? ' hot' : ''}`} data-auction-countdown="">
        {live.accepting ? text : 'Closed'}
      </div>
      <div className="al-sub">{live.accepting ? `Closes ${new Date(live.deadlineAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })}` : 'Bidding has ended'}</div>
      <div className="al-grid">
        <div className="al-cell"><div className="al-l">Lowest bid now</div><div className="al-v" data-auction-lowest="">{live.lowestTotal === null ? 'No bids yet' : money(live.lowestTotal, live.currency)}</div></div>
        <div className="al-cell"><div className="al-l">Bidders</div><div className="al-v">{live.bidders}</div></div>
        {me !== undefined && (
          <div className={`al-cell al-me${me?.rank === 1 ? ' first' : ''}`}>
            <div className="al-l">Your bid</div>
            <div className="al-v" data-auction-me="">{me ? money(me.total, live.currency) : 'Not placed yet'}</div>
            {me?.rank && <div className="al-rank" data-auction-rank="">{me.rank === 1 ? 'You are #1 – lowest' : `You are #${me.rank} of ${live.bidders}`}</div>}
          </div>
        )}
      </div>
      {a && (
        <div className="al-rules">
          {staff && <>A bid in the last {a.windowMinutes} min adds {a.extendByMinutes} min (at most {a.maxExtensions} time{a.maxExtensions === 1 ? '' : 's'}). Bidders are not told. </>}
          Each new bid must be lower than {staff ? 'the bidder\'s' : 'your'} last{a.minDecrementPct ? ` by at least ${a.minDecrementPct}%` : ''}. Names are never shown.
        </div>
      )}
    </div>
  );
}
