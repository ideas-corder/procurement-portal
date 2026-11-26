import { DbError } from './db/db.service';

/**
 * What the client is told when a request fails (audit A3).
 *
 * - An HttpException (400, 403, 404, 409, ...) is a message written for the
 *   user, so its body passes through unchanged – including structured bodies
 *   such as the workflow validator's `errors` array.
 * - A DbError (a statement the database refused) shows only Postgres' own
 *   sentence: trigger refusals are written for people and screens show them.
 *   Never the SQL, the session lines or psql's stderr.
 * - Anything else is a bug: the client gets a fixed sentence and a reference
 *   that finds the full stack in the crash log.
 */
export function errorResponse(e: any, ref: string): { status: number; body: Record<string, unknown> } {
  const status: number = e?.getStatus?.() ?? (typeof e?.status === 'number' ? e.status : 500);
  const isHttp = typeof e?.getStatus === 'function';

  if (isHttp) {
    const eo = e.response;
    const errorTag = eo?.error ?? e?.name ?? 'Error';
    if (eo && typeof eo === 'object' && !Array.isArray(eo)) {
      return { status, body: { statusCode: status, ...eo, error: errorTag } };
    }
    return { status, body: { statusCode: status, message: eo?.message ?? eo ?? e.message, error: errorTag } };
  }

  // Express/body-parser client errors (413 too large, 400 malformed JSON) are
  // not HttpExceptions but carry a 4xx status and a safe, short message.
  if (status >= 400 && status < 500) {
    return { status, body: { statusCode: status, message: String(e?.message ?? 'Bad request'), error: e?.name ?? 'Error' } };
  }

  if (e instanceof DbError) {
    return { status: 500, body: { statusCode: 500, message: e.message, error: 'DatabaseError', ref } };
  }

  return {
    status: 500,
    body: { statusCode: 500, message: `Something went wrong on the server. Reference ${ref}.`, error: 'Internal', ref },
  };
}
