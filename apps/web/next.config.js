/** @type {import('next').NextConfig} */
const API_BASE = process.env.NEXT_PUBLIC_API_BASE || 'http://localhost:33001';
const DEV = process.env.NODE_ENV !== 'production';

/**
 * Security headers for every page (audit A4).
 *
 * The CSP allows exactly what the app uses:
 *   - its own scripts (plus eval in `next dev` only, for React Refresh);
 *   - inline styles (React style={} props, Mermaid's SVG) and the Google Fonts
 *     stylesheet imported in styles/globals.css; font files from gstatic;
 *   - images from itself, data: and blob: (downloads are built as blob: URLs);
 *   - PDF previews in an iframe from blob: URLs;
 *   - network calls to itself (dev hot-reload websocket is covered by 'self')
 *     and to the API.
 * Nothing may frame the app (clickjacking), and forms may only post to itself.
 */
function contentSecurityPolicy() {
  return [
    "default-src 'self'",
    `script-src 'self'${DEV ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    `img-src 'self' data: blob: ${API_BASE}`,
    `connect-src 'self' ${API_BASE}`,
    "object-src 'none'",
    // PDF previews (invoice + PO) are shown in an iframe from a blob: URL.
    "frame-src 'self' blob:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  env: {
    NEXT_PUBLIC_API_BASE: API_BASE,
  },
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'Content-Security-Policy', value: contentSecurityPolicy() },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
      ],
    }];
  },
};
module.exports = nextConfig;
