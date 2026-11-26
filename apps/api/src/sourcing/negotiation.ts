import { BadRequestException } from '@nestjs/common';

/**
 * How a rate agreed offline becomes the vendor's next quotation version
 * (audit B3). Pure, so the money rules are unit-tested without a database.
 *
 * The old negotiate() wrote ONLY the negotiated lines and summed their unit
 * prices as the header total, so negotiating line 1 of a 3-line quote dropped
 * lines 2 and 3 from the vendor's offer and ignored quantities. Now:
 *   - every line of the live version is carried into the new version;
 *   - a negotiated line gets the new unit price, line total = unit x quantity;
 *   - the header total moves by exactly the change on the negotiated lines, so
 *     whatever the live header carried (taxes, discounts) is kept for the rest.
 */
export type RfqLine = { line_no: number; quantity: number };
export type LiveLine = {
  rfq_line_no: number; unit_price: number; total_price: number | null; line_total: number | null; declined: boolean;
};
export type NegotiatedInput = { lineNo: unknown; unitPrice: unknown };
export type PlannedLine = { lineNo: number; unitPrice: number; lineTotal: number; negotiated: boolean };

const round2 = (n: number) => Math.round(n * 100) / 100;
const MAX_PRICE = 1e13; // proc numeric(18,2) holds up to 10^16; leave room for x quantity

export function planNegotiation(
  rfqLines: RfqLine[], liveLines: LiveLine[], liveTotal: number, input: NegotiatedInput[],
): { lines: PlannedLine[]; total: number } {
  const qty = new Map(rfqLines.map(l => [Number(l.line_no), Number(l.quantity)]));
  const seen = new Set<number>();
  const asked = new Map<number, number>();
  for (const l of input) {
    const lineNo = Number(l.lineNo);
    const unitPrice = Number(l.unitPrice);
    if (!Number.isInteger(lineNo) || !qty.has(lineNo)) throw new BadRequestException(`Line ${String(l.lineNo)} is not a line of this RFQ.`);
    if (seen.has(lineNo)) throw new BadRequestException(`Line ${lineNo} is listed twice.`);
    if (!Number.isFinite(unitPrice) || unitPrice < 0 || unitPrice > MAX_PRICE) {
      throw new BadRequestException(`Line ${lineNo}: the unit price must be a number from 0 upwards.`);
    }
    seen.add(lineNo);
    asked.set(lineNo, unitPrice);
  }

  const live = new Map(liveLines.map(l => [Number(l.rfq_line_no), l]));
  const lineNos = [...new Set([...live.keys(), ...asked.keys()])].sort((a, b) => a - b);
  let total = Number(liveTotal);
  const lines: PlannedLine[] = [];
  for (const lineNo of lineNos) {
    const was = live.get(lineNo);
    const wasTotal = was && !was.declined
      ? Number(was.line_total ?? was.total_price ?? round2(Number(was.unit_price) * (qty.get(lineNo) ?? 0)))
      : 0;
    if (asked.has(lineNo)) {
      const unitPrice = asked.get(lineNo)!;
      const lineTotal = round2(unitPrice * (qty.get(lineNo) ?? 0));
      total += lineTotal - wasTotal;
      lines.push({ lineNo, unitPrice, lineTotal, negotiated: true });
    } else {
      lines.push({ lineNo, unitPrice: Number(was!.unit_price), lineTotal: wasTotal, negotiated: false });
    }
  }
  total = round2(total);
  if (total < 0) throw new BadRequestException('The negotiated quotation would total less than zero.');
  return { lines, total };
}
