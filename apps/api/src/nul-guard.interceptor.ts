import { BadRequestException, CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Observable } from 'rxjs';

/**
 * Refuses any request whose JSON body, query string or route params hold a NUL
 * character (\u0000), before it reaches a service.
 *
 * The real defence is in DbService (sqlText refuses NUL where a value becomes
 * SQL). This is the second line: a NUL is never valid input for this API –
 * Postgres cannot even store it in text – so there is no reason to let one
 * travel any further than the front door.
 *
 * It is an interceptor rather than an express middleware because Nest registers
 * its JSON body parser during init, after app.use() middleware, so a middleware
 * would run before the body exists.
 */
@Injectable()
export class NulGuardInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() === 'http') {
      const req = context.switchToHttp().getRequest();
      if (hasNul(req?.body) || hasNul(req?.query) || hasNul(req?.params)) {
        throw new BadRequestException('Text contains an invalid character.');
      }
    }
    return next.handle();
  }
}

/** True when any string (value or key) inside `v` holds a NUL. Exported for tests. */
export function hasNul(v: unknown, depth = 0): boolean {
  if (depth > 32 || v === null || v === undefined) return false;
  if (typeof v === 'string') return v.includes('\0');
  // Uploaded files arrive as Buffers (binary is allowed to hold zero bytes).
  if (typeof v !== 'object' || Buffer.isBuffer(v)) return false;
  if (Array.isArray(v)) return v.some(x => hasNul(x, depth + 1));
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (k.includes('\0') || hasNul(x, depth + 1)) return true;
  }
  return false;
}
