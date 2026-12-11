import { BadRequestException } from '@nestjs/common';

/**
 * Live auction rules (user request 2026-12-11). Pure, so they are unit-tested
 * without a database; the deadline itself is moved by proc.fn_auction_claim
 * (migration 082), atomically, by the database clock.
 */

export type AuctionSettings = {
  mode: 'sealed' | 'auction';
  windowMinutes: number | null;   // a bid in the last N minutes extends the deadline
  extendByMinutes: number | null; // by this much
  maxExtensions: number | null;   // at most this many times
  minDecrementPct: number | null; // optional: each new bid at least this % below the bidder's last one
};

export const SEALED: AuctionSettings = { mode: 'sealed', windowMinutes: null, extendByMinutes: null, maxExtensions: null, minDecrementPct: null };

/** Reads the create-tender body. Sealed unless biddingMode === 'auction'. */
export function auctionSettingsFrom(body: any): AuctionSettings {
  if (body?.biddingMode !== 'auction') {
    if (body?.biddingMode !== undefined && body?.biddingMode !== 'sealed') {
      throw new BadRequestException('Bidding type must be "sealed" or "auction".');
    }
    return SEALED;
  }
  const int = (v: any, name: string, min: number, max: number) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) {
      throw new BadRequestException(`${name} must be a whole number from ${min} to ${max}.`);
    }
    return n;
  };
  const windowMinutes = int(body?.auction?.windowMinutes, 'Extend when a bid comes in the last … minutes', 1, 1440);
  const extendByMinutes = int(body?.auction?.extendByMinutes, 'Extend by … minutes', 1, 1440);
  const maxExtensions = int(body?.auction?.maxExtensions, 'Maximum extensions', 0, 50);
  let minDecrementPct: number | null = null;
  const raw = body?.auction?.minDecrementPct;
  if (raw !== undefined && raw !== null && raw !== '') {
    const p = Number(raw);
    if (!Number.isFinite(p) || p < 0 || p > 50) throw new BadRequestException('Minimum drop per bid must be from 0 to 50 %.');
    minDecrementPct = Math.round(p * 100) / 100;
  }
  return { mode: 'auction', windowMinutes, extendByMinutes, maxExtensions, minDecrementPct };
}

/**
 * Why this auction bid cannot be accepted, or null. A supplier's new bid must
 * be lower than its own previous one (its first bid is free), and – when the
 * tender sets one – lower by at least the minimum drop.
 */
export function auctionBidProblem(previousTotal: number | null, newTotal: number, minDecrementPct: number | null): string | null {
  if (!Number.isFinite(newTotal) || newTotal <= 0) return 'Enter your prices: the total must be above zero.';
  if (previousTotal === null) return null;
  if (newTotal >= previousTotal) {
    return `A new bid must be lower than your current bid (${previousTotal.toLocaleString('en-PK')}).`;
  }
  if (minDecrementPct && minDecrementPct > 0) {
    const ceiling = Math.floor(previousTotal * (1 - minDecrementPct / 100) * 100) / 100;
    if (newTotal > ceiling) {
      return `Each new bid must be at least ${minDecrementPct}% lower than your last one: ${ceiling.toLocaleString('en-PK')} or less.`;
    }
  }
  return null;
}
