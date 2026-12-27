import * as React from 'react';
import { DashboardLayout } from '../../components/layout/dashboard-layout';

export default function ProvidersLayout({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return <DashboardLayout>{children}</DashboardLayout>;
}
