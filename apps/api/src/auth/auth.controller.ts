import { Body, Controller, Get, HttpException, Ip, Param, Post, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { IsEmail, IsString, IsOptional, MinLength } from 'class-validator';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt.guard';
import { SupplierAccountService } from './supplier-account.service';
import { AttemptLimiter, tooManyAttempts } from './attempt-limiter';

class SetPasswordDto {
  @IsString() @MinLength(10) token!: string;
  @IsString() password!: string;
}

class LoginDto {
  @IsEmail() email!: string;
  @IsOptional() @IsString() @MinLength(1) password?: string;
}

const WINDOW_MS = 15 * 60_000;

@Controller('auth')
export class AuthController {
  // Brute-force limits (audit A5). Only failures count.
  //  - one address from one client: 5 wrong tries per 15 minutes;
  //  - one client across all addresses: 50 per 15 minutes (password spraying);
  //  - the public set-password link: 20 failed uses per client per 15 minutes.
  // The client is req.ip; behind a reverse proxy set TRUST_PROXY (main.ts) so
  // this is the visitor, not the proxy – otherwise everyone shares one count.
  private readonly perAccount = new AttemptLimiter(5, WINDOW_MS);
  private readonly perClient = new AttemptLimiter(50, WINDOW_MS);
  private readonly setPasswordTries = new AttemptLimiter(20, WINDOW_MS);

  constructor(
    private readonly auth: AuthService,
    private readonly suppliers: SupplierAccountService,
  ) {}

  @Post('login')
  async login(@Body() body: LoginDto, @Ip() ip: string) {
    const account = `${ip}|${String(body.email ?? '').trim().toLowerCase()}`;
    const wait = Math.max(this.perAccount.retryAfterMs(account), this.perClient.retryAfterMs(ip));
    if (wait > 0) throw tooManyAttempts(wait);
    try {
      const session = await this.auth.login(body);
      this.perAccount.clear(account);
      return session;
    } catch (e) {
      if (e instanceof UnauthorizedException) {
        this.perAccount.fail(account);
        this.perClient.fail(ip);
      }
      throw e;
    }
  }

  /** GET /auth/set-password/:token — public: is this supplier link usable, and for whom. */
  @Get('set-password/:token')
  async describeSetPassword(@Param('token') token: string, @Ip() ip: string) {
    return this.limitSetPassword(ip, () => this.suppliers.describe(token));
  }

  /** POST /auth/set-password — public: consume the one-time link and set the password. */
  @Post('set-password')
  async setPassword(@Body() body: SetPasswordDto, @Ip() ip: string) {
    return this.limitSetPassword(ip, () => this.suppliers.setPassword(body.token, body.password));
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  async me(@Req() req: any) {
    return req.user;
  }

  private async limitSetPassword<T>(ip: string, fn: () => Promise<T>): Promise<T> {
    const wait = this.setPasswordTries.retryAfterMs(ip);
    if (wait > 0) throw tooManyAttempts(wait, 'set-password');
    try {
      const result = await fn();
      // describe() answers an unknown, used or expired link with 200
      // { valid: false } rather than an error; that is a failed guess too.
      if ((result as any)?.valid === false) this.setPasswordTries.fail(ip);
      return result;
    } catch (e) {
      // A refused link or password (4xx) counts; a server fault does not.
      if (e instanceof HttpException && e.getStatus() >= 400 && e.getStatus() < 500) this.setPasswordTries.fail(ip);
      throw e;
    }
  }
}
