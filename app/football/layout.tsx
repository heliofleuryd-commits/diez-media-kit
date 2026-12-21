import { AppShell } from '@/app/components/AppSidebar';

export const metadata = { title: 'Football — diez.gg', robots: 'noindex,nofollow' };

export default function FootballLayout({ children }: { children: React.ReactNode }) {
  return <AppShell><div className="flex-1 min-h-0 overflow-hidden flex flex-col">{children}</div></AppShell>;
}
