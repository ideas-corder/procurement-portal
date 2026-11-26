// `admin-users` — Users & Passwords (audit C1 / PPAF-5).
//
// Staff sign in with their own password. An administrator creates a ONE-TIME
// set-password link for a person and hands it over (WhatsApp, chat, in
// person); there is no email yet. The link is shown once, works once, and any
// older open link for that person stops working.

import { useCallback, useEffect, useState } from 'react';
import Shell from '../components/Shell';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import { canSeeScreen } from '@procurement/roles';

type StaffUser = {
  id: string; email: string; name: string; role: string; active: boolean;
  hasPassword: boolean; openLinkExpires: string | null;
};
type Issued = { userId: string; email: string; url: string; expiresAt: string };

const when = (s: string) => new Date(s).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export default function AdminUsers() {
  const { session } = useSession();
  const user = session?.user;
  const allowed = user ? canSeeScreen(user.role, 'admin-users') : false;
  const [users, setUsers] = useState<StaffUser[] | null>(null);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [copied, setCopied] = useState(false);
  const [q, setQ] = useState('');

  const load = useCallback(async () => {
    try {
      const { data } = await api.get<{ users: StaffUser[] }>('/admin/users');
      setUsers(data.users); setErr('');
    } catch (e) { setErr((e as Error).message); }
  }, []);
  useEffect(() => { if (allowed) load(); }, [allowed, load]);

  const createLink = async (u: StaffUser) => {
    const again = u.hasPassword || u.openLinkExpires;
    if (again && !globalThis.confirm?.(
      `${u.email} ${u.hasPassword ? 'already has a password' : 'already has an open link'}. ` +
      'Create a new link? Their current password keeps working until they set a new one; any older link stops working.')) return;
    setBusy(u.id); setErr(''); setCopied(false);
    try {
      const { data } = await api.post<{ email: string; url: string; expiresAt: string }>(`/admin/users/${u.id}/password-link`, {});
      setIssued({ userId: u.id, ...data });
      await load();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  };

  const copy = async () => {
    if (!issued) return;
    try { await navigator.clipboard.writeText(issued.url); setCopied(true); } catch { setCopied(false); }
  };

  const shown = (users ?? []).filter(u => !q || `${u.email} ${u.name} ${u.role}`.toLowerCase().includes(q.toLowerCase()));
  const without = (users ?? []).filter(u => u.active && !u.hasPassword).length;

  return (
    <Shell title="Users & Passwords" subtitle="Give staff a one-time link to set their own password" screenId="admin-users">
      {!allowed && <div className="card"><div className="card-b">Only an administrator can manage user passwords.</div></div>}
      {err && <div className="card mb-4" style={{ borderColor: 'var(--danger)' }}><div className="card-b">{err}</div></div>}

      {issued && (
        <div className="card mb-4" data-au-issued="" style={{ borderColor: 'var(--success)' }}>
          <div className="card-h"><h3>Link for {issued.email}</h3><span className="meta">shown once · expires {when(issued.expiresAt)}</span></div>
          <div className="card-b">
            <p className="text-sm text-mute" style={{ marginTop: 0 }}>
              Send this to {issued.email} yourself (WhatsApp, chat). It works once. It will not be shown again;
              if it is lost, create a new one.
            </p>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <input readOnly value={issued.url} data-au-link="" style={{ flex: '1 1 320px', fontFamily: 'monospace', fontSize: 12 }}
                     onFocus={e => e.currentTarget.select()} />
              <button type="button" className="btn primary sm" onClick={copy} data-au-copy="">{copied ? 'Copied' : 'Copy link'}</button>
              <button type="button" className="btn ghost sm" onClick={() => setIssued(null)}>Done</button>
            </div>
          </div>
        </div>
      )}

      {allowed && !users && !err && <div className="card"><div className="card-b">Loading users…</div></div>}

      {users && (
        <div className="card">
          <div className="card-h">
            <h3>Staff accounts</h3>
            <span className="meta">{users.length} accounts · {without} active without a password</span>
          </div>
          <div className="card-b">
            <input placeholder="Search by email, name or role" value={q} onChange={e => setQ(e.target.value)} style={{ maxWidth: 320, marginBottom: 12 }} />
            <table className="table" data-au-table="">
              <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Password</th><th style={{ textAlign: 'right' }}></th></tr></thead>
              <tbody>
                {shown.map(u => (
                  <tr key={u.id} data-au-user={u.email} style={u.active ? undefined : { opacity: 0.5 }}>
                    <td>{u.name}{!u.active && <span className="text-sm text-mute"> (inactive)</span>}</td>
                    <td className="mono text-sm">{u.email}</td>
                    <td>{u.role}</td>
                    <td>
                      {u.hasPassword
                        ? <span className="pill success">Set</span>
                        : u.openLinkExpires
                          ? <span className="pill info">Link sent · until {when(u.openLinkExpires)}</span>
                          : <span className="pill warn">No password</span>}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {u.active && (
                        <button type="button" className="btn sm" disabled={busy === u.id} onClick={() => createLink(u)} data-au-create={u.email}>
                          {busy === u.id ? 'Creating…' : u.hasPassword ? 'Reset link' : 'Create password link'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Shell>
  );
}
