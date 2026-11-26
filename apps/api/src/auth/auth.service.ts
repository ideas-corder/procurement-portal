import { Injectable, UnauthorizedException } from '@nestjs/common';
import { SupplierAccountService } from './supplier-account.service';
import { JwtService } from '@nestjs/jwt';
import { DbService } from '../db/db.service';
import { pgArray } from '../db/pg-array';

export type LoginInput = { email: string; password?: string };
export type AuthenticatedUser = {
  id: string;
  email: string;
  displayName: string;
  role: string;
  costCenterIds: string[];
  /**
   * The vendor record this login acts for (Wave 4 / migration 028). Null for
   * every non-supplier session, and NOT nullable for role='vendor' — the CHECK
   * ck_users_vendor_role enforces that in the database.
   *
   * This is the ONLY thing that scopes a supplier session. Carrying it on the
   * session means the supplier endpoints can never be talked into widening their
   * own scope by a request body.
   */
  vendorId: string | null;
};

/** Columns every session read needs. `vendor_id` added by migration 028. */
const SESSION_COLUMNS = 'id, email, display_name, role, cost_center_ids, vendor_id';

/**
 * Postgres array literals look like `{val1,val2}` (no quotes for non-string
 * types, double-quoted for text). The DbService returns them as raw strings
 * via CSV mode, so they are parsed before they reach controller code — by
 * `pgArray`, which now has ONE owner in `db/pg-array.ts` rather than a copy per
 * call site.
 */

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DbService,
    private readonly jwt: JwtService,
    private readonly suppliers: SupplierAccountService,
  ) {}

  /**
   * Sign in: the account must exist and be active, and its password must be
   * right (SupplierAccountService.checkPassword). Accounts without a password
   * get one through a one-time link from an administrator; only a developer
   * machine with DEMO_LOGIN=1 lets them in without one.
   */
  async login(input: LoginInput): Promise<{ token: string; user: AuthenticatedUser }> {
    const r = await this.db.query<{
      id: string;
      email: string;
      display_name: string;
      role: string;
      cost_center_ids: string | null;
      vendor_id: string | null;
    }>(
      `SELECT ${SESSION_COLUMNS}
         FROM core.users
        WHERE email = $1 AND active = true
        LIMIT 1`,
      [input.email],
      { bypassRls: true },
    );
    if (r.rows.length === 0) throw new UnauthorizedException('invalid credentials');
    const u = r.rows[0];
    // EVERY login checks a password (audit C1 / PPAF-5: staff used to be let in
    // with any password). The rule, including the developer-only demo login,
    // is in SupplierAccountService.checkPassword.
    const refusal = await this.suppliers.checkPassword(u.id, u.role, input.password);
    if (refusal) throw new UnauthorizedException(refusal);
    const user: AuthenticatedUser = {
      id: u.id,
      email: u.email,
      displayName: u.display_name,
      role: u.role,
      costCenterIds: pgArray(u.cost_center_ids),
      vendorId: u.vendor_id ?? null,
    };
    const token = await this.jwt.signAsync({
      sub: user.id,
      email: user.email,
      role: user.role,
    });
    return { token, user };
  }

  async verify(token: string): Promise<AuthenticatedUser> {
    try {
      const payload = await this.jwt.verifyAsync<{ sub: string; email: string; role: string }>(token);
      const r = await this.db.query<{
        id: string;
        email: string;
        display_name: string;
        role: string;
        cost_center_ids: string | null;
        vendor_id: string | null;
      }>(
        `SELECT ${SESSION_COLUMNS}
           FROM core.users WHERE id = $1 AND active = true`,
        [payload.sub],
        { bypassRls: true },
      );
      if (r.rows.length === 0) throw new UnauthorizedException('user not found');
      const u = r.rows[0];
      return {
        id: u.id,
        email: u.email,
        displayName: u.display_name,
        role: u.role,
        costCenterIds: pgArray(u.cost_center_ids),
        vendorId: u.vendor_id ?? null,
      };
    } catch {
      throw new UnauthorizedException('invalid token');
    }
  }
}
