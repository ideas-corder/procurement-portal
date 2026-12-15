import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { NulGuardInterceptor } from './nul-guard.interceptor';
import { errorResponse } from './http-error';
import { securityHeaders } from './security-headers';
import { assertDemoLoginSafe, demoLoginAllowed } from './auth/demo-login';
import { randomBytes } from 'node:crypto';
import { ArgumentsHost, Logger, ValidationPipe } from '@nestjs/common';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { join as pathJoin } from 'node:path';

// Crash log so 500s leave a trail we can read after the fact.
//
// The default is anchored to this module, NOT to process.cwd(). It used to be
// pathJoin(process.cwd(), 'apps/api/.api-crash.log'), which is correct only when
// the API is launched from the repository root. Launched from apps/api — which
// is how `npm run start` and .launch-api.ps1 both do it — cwd() is already
// .../apps/api, so the path became .../apps/api/apps/api/.api-crash.log and the
// log silently created a junk tree one directory deeper every run. A path that
// changes with the launch directory is how storage roots get scattered, too.
//
// One `..` from apps/api/{src,dist} lands on apps/api either way, so the file
// sits beside the API package for dev and compiled builds alike.
const CRASH_LOG =
  process.env.API_CRASH_LOG || pathJoin(__dirname, '..', '.api-crash.log');
function logCrash(scope: string, err: unknown) {
  try {
    const dir = CRASH_LOG.replace(/[\\/][^\\/]+$/, '');
    if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true });
    // A DbError keeps the statement and psql's output in `detail` (never sent
    // to the client), so that is written here, where it is needed.
    const detail = (err as any)?.detail ? `\n${(err as any).detail}` : '';
    const line = `[${new Date().toISOString()}] [${scope}] ${(err as any)?.stack || err}${detail}\n`;
    appendFileSync(CRASH_LOG, line);
  } catch { /* ignore */ }
}

async function bootstrap() {
  // Allow-list defaults to the three web ports + 127.0.0.1 variants.
  const defaultOrigins = [
    'http://localhost:33002', 'http://127.0.0.1:33002',
    'http://localhost:33003', 'http://127.0.0.1:33003',
    'http://localhost:33004', 'http://127.0.0.1:33004',
  ];
  const allowed = (process.env.API_CORS_ORIGINS || defaultOrigins.join(','))
    .split(',').map(s => s.trim()).filter(Boolean);

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { cors: false });
  // Demo login (no password) must never be on in production (audit C1). After
  // create(), because ConfigModule loads apps/api/.env during it.
  assertDemoLoginSafe();
  if (demoLoginAllowed()) {
    Logger.warn('DEMO_LOGIN=1: accounts without a password can sign in with any password. Developer machine only.', 'Auth');
  }
  // Behind a reverse proxy (Caddy/nginx), req.ip is the proxy unless express
  // is told to trust it; the sign-in limits (auth.controller) count per req.ip,
  // so without this every visitor would share one count. Set TRUST_PROXY to
  // the proxy hop count (e.g. 1) or address. Unset: req.ip is the socket peer.
  if (process.env.TRUST_PROXY) {
    const v = process.env.TRUST_PROXY;
    app.set('trust proxy', /^\d+$/.test(v) ? Number(v) : v);
  }
  // Security headers on every response (audit A4); no "X-Powered-By: Express".
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  // A NUL character is never valid input; refuse it before any service runs.
  app.useGlobalInterceptors(new NulGuardInterceptor());

  app.enableCors({
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);            // same-origin / curl / no Origin header
      if (allowed.includes(origin)) return cb(null, true);
      Logger.warn(`CORS reject origin=${origin} allowed=${JSON.stringify(allowed)}`, 'CORS');
      return cb(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // `x-file-name` and `x-file-kind` are NOT optional extras here.
    //
    // Every JSON call sends only content-type + authorization, so this list used
    // to be exactly right for them — and the attachment upload still failed on
    // every single attempt with a bare "Failed to fetch". A header outside this
    // list is not rejected by the server: the BROWSER blocks the request at the
    // preflight, before it leaves, and the only symptom is `TypeError: Failed
    // to fetch`. Nothing reaches the log, nothing reaches the API, and the
    // officer is told a quotation upload failed with no way to find out why.
    //
    // Both upload paths send these — the internal Receive Quotation attachment
    // (apps/web/lib/api.ts uploadFile) and the supplier portal's own quotation
    // upload (vendor-portal.controller.ts reads the same two headers).
    allowedHeaders: ['content-type', 'authorization', 'x-file-name', 'x-file-kind',
      // Supplier invoice upload (F2): the PDF is the body, the fields ride in headers.
      'x-po-number', 'x-invoice-number', 'x-invoice-amount', 'x-invoice-bytes', 'x-po-file-name',
      // Public vendor onboarding: the form in a header, the documents as the body.
      'x-application', 'x-file-names', 'x-file-sizes'],
  });

  // Global filter: log every thrown error to disk.
  app.useGlobalFilters({
    catch(exception: unknown, host: ArgumentsHost) {
      const ctx = host.switchToHttp();
      const req = ctx.getRequest();
      const res = ctx.getResponse();
      const e = exception as any;
      // What the client sees is decided in http-error.ts: HttpException bodies
      // pass through (structured ones too, e.g. the workflow validator's
      // `errors`), a database refusal shows only Postgres' sentence, anything
      // else a fixed sentence. The full error – SQL included – goes to the
      // crash log under `ref`, so a reported reference finds it.
      const ref = randomBytes(4).toString('hex');
      const { status, body } = errorResponse(e, ref);
      logCrash(`exception ref=${ref}`, e);
      Logger.error(`${req?.method ?? '?'} ${req?.url ?? '?'} -> ${status} ${JSON.stringify(body)} ref=${ref}`, e?.stack, 'Http');
      res.status(status).json(body);
    },
  });

  process.on('unhandledRejection', (r) => logCrash('unhandledRejection', r));
  process.on('uncaughtException', (e) => logCrash('uncaughtException', e));

  const port = Number(process.env.API_PORT || 33001);
  // Node's app.listen(port) already binds to all interfaces; passing a hostname
  // forces a DNS lookup that breaks on Windows when the host is '0.0.0.0'.
  await app.listen(port);
  Logger.log(`Procurement API listening on :${port} (CORS allow=${JSON.stringify(allowed)})`, 'Bootstrap');
}
bootstrap();