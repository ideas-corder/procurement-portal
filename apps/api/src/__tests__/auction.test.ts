/**
 * Live auction rules (2026-12-11): settings and the "lower than your last bid" rule.
 * The deadline extension itself is proc.fn_auction_claim (SQL) – see probe_auction_claim.
 *
 *   npm run test:api
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException } from '@nestjs/common';
import { auctionBidProblem, auctionSettingsFrom, SEALED } from '../tenders/auction';

test('AU1 sealed is the default; auction needs its three numbers', () => {
  assert.deepEqual(auctionSettingsFrom({}), SEALED);
  assert.deepEqual(auctionSettingsFrom({ biddingMode: 'sealed' }), SEALED);
  assert.deepEqual(
    auctionSettingsFrom({ biddingMode: 'auction', auction: { windowMinutes: 10, extendByMinutes: 10, maxExtensions: 3 } }),
    { mode: 'auction', windowMinutes: 10, extendByMinutes: 10, maxExtensions: 3, minDecrementPct: null },
  );
  assert.equal(auctionSettingsFrom({ biddingMode: 'auction', auction: { windowMinutes: 5, extendByMinutes: 60, maxExtensions: 0, minDecrementPct: '0.5' } }).minDecrementPct, 0.5);
});

test('AU2 bad settings are refused', () => {
  for (const auction of [
    {}, { windowMinutes: 0, extendByMinutes: 10, maxExtensions: 3 }, { windowMinutes: 10, extendByMinutes: 1441, maxExtensions: 3 },
    { windowMinutes: 10, extendByMinutes: 10, maxExtensions: 51 }, { windowMinutes: 2.5, extendByMinutes: 10, maxExtensions: 3 },
    { windowMinutes: 10, extendByMinutes: 10, maxExtensions: 3, minDecrementPct: 60 },
  ]) assert.throws(() => auctionSettingsFrom({ biddingMode: 'auction', auction }), BadRequestException, JSON.stringify(auction));
  assert.throws(() => auctionSettingsFrom({ biddingMode: 'dutch' }), BadRequestException);
});

test('AU3 a new bid must beat the bidder\'s own last bid', () => {
  assert.equal(auctionBidProblem(null, 100000, null), null);            // first bid
  assert.equal(auctionBidProblem(100000, 99999, null), null);
  assert.match(auctionBidProblem(100000, 100000, null)!, /lower than your current bid/);
  assert.match(auctionBidProblem(100000, 120000, null)!, /lower than your current bid/);
  assert.match(auctionBidProblem(null, 0, null)!, /above zero/);
});

test('AU4 the minimum drop per bid', () => {
  // 1% of 100,000 -> must be 99,000 or less
  assert.equal(auctionBidProblem(100000, 99000, 1), null);
  assert.match(auctionBidProblem(100000, 99500, 1)!, /at least 1% lower/);
});
