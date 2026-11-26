import { NotFoundException } from '@nestjs/common';
import type { DbService } from '../db/db.service';

/**
 * Who may read a purchase requisition – and therefore everything hanging off
 * it: its quotes, comparative statement, award matrix, negotiations and files
 * (audit B1/B2).
 *
 * This is the database's own rule, policy `prs_visibility` on
 * proc.purchase_requisitions, written out as a predicate:
 *   - the requester who raised it;
 *   - a head of department, for their own department's requests;
 *   - the roles that see all procurement (core.fn_role_sees_all_procurement:
 *     admin, procurement, procurement_manager, cs, finance, cfo, mc, audit, hr).
 * A supplier matches none of these.
 *
 * Why the API states it again: the API connects as a superuser with BYPASSRLS
 * (audit C3), so the policy never runs. Using the same DB functions and the
 * session values DbService already sets (user id, role, department) keeps the
 * two definitions identical. When C3 makes RLS real, this becomes a second
 * line of defence rather than the only one.
 */
export const PR_VISIBLE_SQL = (alias = 'pr') => `(
  ${alias}.requester_user_id = core.fn_current_user_id()
  OR (core.fn_current_user_role() = 'hod' AND ${alias}.department_id = core.fn_current_user_department_id())
  OR core.fn_role_sees_all_procurement()
)`;

export type VisibilityCtx = { userId: string; role: string; costCenterIds?: string[] };

/**
 * 404 unless the caller may see this PR. 404 rather than 403 so a guessed id
 * does not confirm that the request exists.
 */
export async function assertPrVisible(db: DbService, prId: string | null | undefined, ctx: VisibilityCtx): Promise<void> {
  if (!prId) throw new NotFoundException('PR not found');
  const r = await db.query<{ ok: boolean | string }>(
    `SELECT true AS ok FROM proc.purchase_requisitions pr
      WHERE pr.id = $1::uuid AND ${PR_VISIBLE_SQL('pr')}`,
    [prId],
    { userId: ctx.userId, role: ctx.role, costCenterIds: ctx.costCenterIds ?? [] },
  );
  if (r.rows.length === 0) throw new NotFoundException('PR not found');
}
