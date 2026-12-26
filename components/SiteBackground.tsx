'use client';

import { usePathname } from 'next/navigation';
import Grainient from './Grainient';

/** The animated gradient behind the site. The signup page at /grow gets a plain white background: calmer, and faster on phones. */
export default function SiteBackground() {
  const plain = usePathname().startsWith('/grow');
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 0, background: plain ? '#ffffff' : '#1a0a3d' }}>
      {!plain && <Grainient color1="#9edaff" color2="#5227FF" color3="#b0a3f0" />}
    </div>
  );
}
