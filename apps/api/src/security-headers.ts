import type { NextFunction, Request, Response } from 'express';

/**
 * Response headers on every API reply (audit A4).
 *
 * The API returns JSON and files, never pages, so the policy is the strictest
 * one: nothing may load, nothing may frame it, the browser must not guess a
 * content type, and no referrer leaves. The file download routes set their own
 * `default-src 'none'; sandbox` afterwards, which replaces this one.
 *
 * Strict-Transport-Security is NOT sent: it only means something over HTTPS,
 * which arrives with the reverse proxy (audit C5) – add it there.
 */
export const API_SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
};

export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  for (const [k, v] of Object.entries(API_SECURITY_HEADERS)) res.setHeader(k, v);
  next();
}
