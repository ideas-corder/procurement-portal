import { Controller, ForbiddenException, Get, Injectable, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt.guard';
import { DbService } from '../db/db.service';
import { SupplierAccountService } from '../auth/supplier-account.service';
import type { AuthenticatedUser } from '../auth/auth.service';

/**
 * Admin → Users (audit C1 / PPAF-5). Staff sign in with their own password;
 * an administrator gives each one a ONE-TIME link to set it (decision
 * 2026-11-26) – the same mechanism supplier accounts use. Admin only.
 */
@Injectable()
export class UsersAdminService {
  constructor(
    private readonly db: DbService,
    private readonly accounts: SupplierAccountService,
  ) {}

  private assertAdmin(role: string) {
    if (role !== 'admin') throw new ForbiddenException('Only an administrator may manage user passwords.');
  }

  /** Every staff account, whether it has a password yet, and any open link. */
  async list(user: AuthenticatedUser) {
    this.assertAdmin(user.role);
    const r = await this.db.query<any>(
      `SELECT u.id, u.email, u.display_name, u.role, u.active,
              (u.supplier_password_hash IS NOT NULL) AS has_password,
              (SELECT max(t.expires_at) FROM core.password_set_tokens t
                WHERE t.user_id = u.id AND t.used_at IS NULL AND t.expires_at > now()) AS open_link_expires
         FROM core.users u
        WHERE u.role <> 'vendor'
        ORDER BY u.active DESC, u.role, u.email`,
      [], { userId: user.id, role: user.role, bypassRls: true },
    );
    const yes = (v: unknown) => v === true || v === 't';
    return {
      users: r.rows.map((x: any) => ({
        id: x.id, email: x.email, name: x.display_name, role: x.role, active: yes(x.active),
        hasPassword: yes(x.has_password), openLinkExpires: x.open_link_expires ?? null,
      })),
    };
  }

  /** A new one-time set-password link for one staff account (any older open link stops working). */
  async passwordLink(user: AuthenticatedUser, userId: string) {
    this.assertAdmin(user.role);
    const t = await this.db.query<any>(
      `SELECT id, email, role FROM core.users WHERE id = $1::uuid AND active`, [userId], { bypassRls: true },
    );
    if (t.rows.length === 0) throw new NotFoundException('user not found');
    if (t.rows[0].role === 'vendor') {
      throw new ForbiddenException('Supplier password links are issued from the vendor application screen.');
    }
    const link = await this.accounts.issueSetPasswordLink(userId, user.id);
    await this.db.query(
      `INSERT INTO audit.audit_log (actor_user_id, entity, entity_id, action, before, after, reason)
       VALUES ($1::uuid, 'core.users', $2::text, 'update', NULL, $3::jsonb, $4::text)`,
      [user.id, userId, JSON.stringify({ password_link_issued: true, email: t.rows[0].email, expires_at: link.expiresAt }),
       'Set-password link issued by an administrator'],
      { userId: user.id, role: user.role, bypassRls: true },
    );
    return { email: link.email, url: link.link, expiresAt: link.expiresAt };
  }
}

@UseGuards(JwtAuthGuard)
@Controller('admin/users')
export class UsersAdminController {
  constructor(private readonly svc: UsersAdminService) {}

  /** GET /admin/users */
  @Get()
  list(@Req() req: any) { return this.svc.list(req.user as AuthenticatedUser); }

  /** POST /admin/users/:id/password-link — the link is returned ONCE. */
  @Post(':id/password-link')
  link(@Param('id', new ParseUUIDPipe()) id: string, @Req() req: any) {
    return this.svc.passwordLink(req.user as AuthenticatedUser, id);
  }
}
