// The tender assistant: a chat bubble for procurement and CS.
//
// Answers come from POST /assistant/chat, which reads the question with the
// local model and writes every figure from the database (sealed bids stay
// sealed). This component only renders: **bold**, bullet lines and links.

import { Fragment, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { api } from '../lib/api';

type Reply = {
  answer: string; language: 'en' | 'ur'; intent: string; engine: 'model' | 'rules';
  suggestions: string[]; links: Array<{ label: string; href: string }>;
};
type Msg = { from: 'me' | 'bot'; text: string; links?: Reply['links']; engine?: Reply['engine'] };

// The assistant's own interface is English. It answers in Roman Urdu only when
// the question was asked in Roman Urdu (decided by the API).
const START: Msg = {
  from: 'bot',
  text: 'Hello. I can answer questions about tenders and bids. For example:\n' +
        '• "Which tenders close this week?"\n• "Who has the lowest bid on RFQ-2026-200110?"\n• "What is the best bid on the laptop tender?"',
};
const FIRST_SUGGESTIONS = ['Which tenders are open?', 'Which tenders close this week?', 'Which tenders are waiting for approval?', 'Give me a summary'];

/** **bold** and line breaks, nothing else: the text is ours, never HTML. */
function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split('\n').map((line, i) => (
        <div key={i} style={{ marginTop: i && line.startsWith('•') ? 2 : i ? 6 : 0 }}>
          {line.split(/(\*\*[^*]+\*\*)/g).map((part, j) =>
            part.startsWith('**') && part.endsWith('**')
              ? <b key={j}>{part.slice(2, -2)}</b>
              : <Fragment key={j}>{part}</Fragment>)}
        </div>
      ))}
    </>
  );
}

export default function AssistantWidget() {
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([START]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [suggest, setSuggest] = useState<string[]>(FIRST_SUGGESTIONS);
  const [status, setStatus] = useState<{ up: boolean; present: boolean } | null>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth' }); }, [msgs, busy, open]);
  useEffect(() => {
    if (!open || status) return;
    api.get<{ up: boolean; present: boolean }>('/assistant/status').then(r => setStatus(r.data)).catch(() => setStatus({ up: false, present: false }));
  }, [open]);

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setInput('');
    setMsgs(m => [...m, { from: 'me', text: q }]);
    setBusy(true);
    try {
      const r = await api.post<Reply>('/assistant/chat', { message: q });
      setMsgs(m => [...m, { from: 'bot', text: r.data.answer, links: r.data.links, engine: r.data.engine }]);
      setSuggest(r.data.suggestions ?? []);
    } catch (e: any) {
      setMsgs(m => [...m, { from: 'bot', text: `Sorry, I could not answer that right now. ${e.message}` }]);
    } finally {
      setBusy(false);
    }
  }

  const live = status ? status.up && status.present : null;

  return (
    <>
      {open && (
        <div role="dialog" aria-label="Tender assistant" data-assistant=""
             style={{
               position: 'fixed', right: 20, bottom: 88, width: 380, maxWidth: 'calc(100vw - 40px)', height: 540,
               maxHeight: 'calc(100vh - 120px)', background: 'var(--surface)', border: '1px solid var(--line)',
               borderRadius: 16, boxShadow: '0 18px 50px rgba(15,23,42,.22)', display: 'flex', flexDirection: 'column',
               zIndex: 80, overflow: 'hidden',
             }}>
          <div style={{ background: 'linear-gradient(120deg,#0f2a4a,#2E86C1)', color: '#fff', padding: '12px 14px', display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ width: 34, height: 34, borderRadius: 10, background: 'rgba(255,255,255,.15)', display: 'grid', placeItems: 'center', fontWeight: 800 }}>AI</span>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 800 }}>Tender Assistant</div>
              <div style={{ fontSize: 11.5, opacity: .85 }} data-assistant-status="">
                {live === null ? 'Checking status…' : live ? '● Online' : '● Limited mode (model offline)'}
              </div>
            </div>
            <button onClick={() => setOpen(false)} aria-label="Close" style={{ background: 'transparent', border: 0, color: '#fff', fontSize: 20, cursor: 'pointer' }}>×</button>
          </div>

          <div style={{ flex: 1, overflowY: 'auto', padding: 12, background: 'var(--bg)' }} data-assistant-log="">
            {msgs.map((m, i) => (
              <div key={i} style={{ display: 'flex', justifyContent: m.from === 'me' ? 'flex-end' : 'flex-start', marginBottom: 10 }}>
                <div data-assistant-msg={m.from}
                     style={{
                       maxWidth: '86%', padding: '9px 12px', borderRadius: 12, fontSize: 13, lineHeight: 1.5,
                       background: m.from === 'me' ? 'var(--accent)' : 'var(--surface)', color: m.from === 'me' ? '#fff' : 'var(--text)',
                       border: m.from === 'me' ? 0 : '1px solid var(--line)',
                       borderBottomRightRadius: m.from === 'me' ? 4 : 12, borderBottomLeftRadius: m.from === 'me' ? 12 : 4,
                     }}>
                  <Rich text={m.text} />
                  {m.links && m.links.length > 0 && (
                    <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {/* At most three: the answer text already lists the rest. */}
                      {m.links.slice(0, 3).map(l => (
                        <Link key={l.href} href={l.href} style={{ fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                              onClick={() => setOpen(false)} title={l.label}>↗ {l.label}</Link>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {busy && <div className="text-sm text-mute" data-assistant-typing="">Thinking…</div>}
            <div ref={end} />
          </div>

          {suggest.length > 0 && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', padding: '8px 10px 0', borderTop: '1px solid var(--line)' }}>
              {suggest.slice(0, 4).map(s => (
                <button key={s} type="button" className="tp-chip" onClick={() => send(s)} disabled={busy} style={{ fontSize: 11.5, padding: '4px 10px' }}>{s}</button>
              ))}
            </div>
          )}
          <form onSubmit={e => { e.preventDefault(); send(input); }} style={{ display: 'flex', gap: 8, padding: 10 }}>
            <input type="text" value={input} onChange={e => setInput(e.target.value)} placeholder="Ask about tenders and bids…"
                   maxLength={500} style={{ flex: 1 }} data-assistant-input="" disabled={busy} />
            <button type="submit" className="btn primary sm" disabled={busy || !input.trim()} data-assistant-send="">Send</button>
          </form>
        </div>
      )}

      <button type="button" onClick={() => setOpen(o => !o)} aria-label="Tender assistant" data-assistant-toggle=""
              style={{
                position: 'fixed', right: 20, bottom: 20, width: 56, height: 56, borderRadius: '50%', border: 0, cursor: 'pointer',
                background: 'linear-gradient(135deg,#1F3A5F,#2E86C1)', color: '#fff', boxShadow: '0 10px 28px rgba(31,58,95,.35)',
                display: 'grid', placeItems: 'center', zIndex: 81,
              }}>
        {open ? <span style={{ fontSize: 24, lineHeight: 1 }}>×</span> : (
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 12a8 8 0 01-11.6 7.1L4 20l1.1-4.3A8 8 0 1121 12z" /><path d="M8 11h.01M12 11h.01M16 11h.01" />
          </svg>
        )}
      </button>
    </>
  );
}
