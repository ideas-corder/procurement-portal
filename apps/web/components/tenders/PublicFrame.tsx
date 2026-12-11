import Link from 'next/link';
import type { ReactNode } from 'react';
import { useSession } from '../../lib/session';

/** Where suppliers register: the public onboarding app. */
export const ONBOARDING_URL = (process.env.NEXT_PUBLIC_ONBOARDING_URL || 'http://localhost:33004').replace(/\/+$/, '');

/**
 * Chrome for the public tender pages: a solid navy top bar, a tinted page
 * background, full width (redesign 2026-12-11). No sidebar, no login needed.
 */
export default function PublicFrame({ children, bleed = false }: { children: ReactNode; bleed?: boolean }) {
  const { session } = useSession();
  const isVendor = session?.user?.role === 'vendor';
  return (
    <div className="pb-page">
      <div className="tp-topbar pb-topbar">
        <Link href="/open-tenders" className="tp-brand">
          <span className="pb-logo">P</span>
          PakBoxes Tenders
        </Link>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {isVendor ? (
            <Link href="/supplier/tenders" className="btn sm primary">My supplier dashboard</Link>
          ) : session ? (
            <Link href="/dashboard" className="btn sm">Back to the portal</Link>
          ) : (
            <>
              <a href={ONBOARDING_URL} className="btn sm ghost" data-register-link="">Register as supplier</a>
              <Link href="/?next=%2Fsupplier%2Ftenders" className="btn sm primary">Supplier sign in</Link>
            </>
          )}
        </div>
      </div>
      {/* bleed: the page draws its own full-width bands (the board); otherwise padded content. */}
      <div className={bleed ? 'pb-bleed' : 'tp-public-wrap'}>{children}</div>
    </div>
  );
}
