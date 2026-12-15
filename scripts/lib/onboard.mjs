// Submit a vendor onboarding application the way the public form does
// (migration 089): the form fields in the x-application header and the
// documents (1 to 10, PDF / JPG / PNG) back to back as the body.
//
//   applyVendor(API, { method: 'POST', body: { legalName, ntn, ... } })
//
// Same call shape as the scripts' own api() helpers, so a call site only
// swaps `api('/onboarding/applications', ` for `applyVendor(API, `.
// A phone number and one small PDF are added when the caller gives none.

export const TINY_PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'latin1');

export async function applyVendor(api, { body = {}, files } = {}) {
  const app = { contactPhone: '03001234567', ...body };
  const docs = files ?? [{ name: 'registration.pdf', data: TINY_PDF }];
  const r = await fetch(`${api}/onboarding/applications`, {
    method: 'POST',
    headers: {
      'content-type': 'application/octet-stream',
      'x-application': encodeURIComponent(JSON.stringify(app)),
      'x-file-names': docs.map((d) => encodeURIComponent(d.name)).join(','),
      'x-file-sizes': docs.map((d) => d.data.length).join(','),
    },
    body: Buffer.concat(docs.map((d) => d.data)),
  });
  const t = await r.text();
  let data; try { data = t ? JSON.parse(t) : null; } catch { data = t; }
  return { status: r.status, data, ok: r.ok };
}
