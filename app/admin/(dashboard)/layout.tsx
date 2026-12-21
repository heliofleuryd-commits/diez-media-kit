import { AppShell } from '@/app/components/AppSidebar';

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return <AppShell><main className="flex-1 min-h-0 overflow-auto">{children}</main></AppShell>;
}
