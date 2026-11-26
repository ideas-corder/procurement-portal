import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { useSession } from '../lib/session';
import { safeNext } from '../lib/safeNext';

const DEV = process.env.NODE_ENV !== 'production';

export default function Login() {
  const { session, login } = useSession();
  const router = useRouter();
  // Pre-filled demo account only in a development build (audit C1 / PPAF-5:
  // real deployments sign in with real passwords).
  const [email, setEmail] = useState(DEV ? 'requester@pakboxes.pk' : '');
  const [password, setPassword] = useState(DEV ? 'demo' : '');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Arriving from the supplier set-password page: `/?email=...` pre-fills the
  // address and leaves the password empty for the one just chosen.
  useEffect(() => {
    const q = router.query.email;
    if (typeof q === 'string' && q) { setEmail(q); setPassword(''); }
  }, [router.query.email]);

  // `?next=/path` returns the user where they were going (e.g. a tender they
  // opened publicly). Only an in-app path is honoured, never another site –
  // see lib/safeNext.ts for the cases a simple prefix check missed.
  const next = safeNext(router.query.next);

  if (session) {
    if (typeof window !== 'undefined') router.replace(next);
    return null;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const pw = (password || '').trim() || (DEV ? 'demo' : '');
      await login(email, pw);
      router.push(next);
    } catch (e: any) {
      setErr(e.message || 'login failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-screen">
      <div className="login-shell">
        <div style={{ textAlign: 'center', marginBottom: 32 }}>
          <div className="brand-logo lg">P</div>
          <h1 style={{ fontSize: 24, fontWeight: 700, color: 'var(--navy)', marginBottom: 4 }}>Procurement Portal</h1>
          <p className="text-mute text-sm">Sign in to continue</p>
        </div>
        <div className="card">
          <div className="card-b">
            <form onSubmit={submit}>
              <label className="field">
                <span className="lbl">Email <span className="req">*</span></span>
                <input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@pakboxes.pk" required />
              </label>
              <label className="field">
                <span className="lbl">Password <span className="req">*</span></span>
                <input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="••••••••" required />
              </label>
              {err && <div className="alert danger" style={{ marginTop: 10, marginBottom: 0 }}>{err}</div>}
              <button type="submit" className="btn primary" style={{ width: '100%', justifyContent: 'center', marginTop: 12 }} disabled={busy}>
                {busy ? 'Signing in…' : 'Sign in'}
              </button>
            </form>
          </div>
        </div>
        <p className="text-sm" style={{ textAlign: 'center', marginTop: 14 }}>
          <a href="/open-tenders" data-open-tenders-link="">Browse open tenders &rarr;</a>
        </p>
        <p className="text-sm text-mute" style={{ textAlign: 'center', marginTop: 16, lineHeight: 1.55 }}>
          Demo: <code>requester@pakboxes.pk</code> / <code>demo</code> &middot; or any from the list below.<br />
          <b>Department HODs</b> (the approval role):{' '}
          <code>hod.sales@</code> &middot; <code>hod.it@</code> &middot; <code>hod.finance@</code> &middot;{' '}
          <code>hod.hr@</code> &middot; <code>hod.operations@</code> <code>(all @pakboxes.pk)</code><br />
          <b>Other roles</b>: <code>procurement@</code> &middot; <code>finance@</code> &middot; <code>cfo@</code>
          {' '}<code>@pakboxes.pk</code> &middot; <code>admin@pakboxes.pk</code> (alias for all internal roles)<br />
          <span className="text-xs">
            Note: <code>hod.finance@</code> is the Finance HOD; <code>finance@</code> is the Finance
            Officer. Same department, different permissions — approvals belong to the <code>hod.</code> account.
          </span>
        </p>
      </div>
    </div>
  );
}