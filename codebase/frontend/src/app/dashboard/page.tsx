'use client';

import * as React from 'react';
import Link from 'next/link';
import { Activity, Film, Key, Sparkles, Video } from 'lucide-react';
import { DashboardLayout } from '../../components/layout/dashboard-layout';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { useAuthStore } from '../../stores/auth-store';
import { fetchProjects } from '../../lib/api/projects';
import { fetchProviderConnections } from '../../lib/api/provider-connections';
import { fetchUsageSummary, UsageSummary } from '../../lib/api/usage';
import { VideoProject } from '../../types/projects';

export default function DashboardPage(): React.JSX.Element {
  const user = useAuthStore((state) => state.user);
  const [projects, setProjects] = React.useState<VideoProject[]>([]);
  const [connectedKeys, setConnectedKeys] = React.useState<number>(0);
  const [usage, setUsage] = React.useState<UsageSummary | null>(null);
  const [loading, setLoading] = React.useState<boolean>(true);

  React.useEffect(() => {
    let active = true;
    async function loadDashboard() {
      try {
        const [projRes, connRes, usageRes] = await Promise.allSettled([
          fetchProjects({ limit: 50 }),
          fetchProviderConnections(),
          fetchUsageSummary(),
        ]);
        if (!active) return;
        if (projRes.status === 'fulfilled') setProjects(projRes.value.data);
        if (connRes.status === 'fulfilled') {
          setConnectedKeys(connRes.value.filter((c) => c.isEnabled).length);
        }
        if (usageRes.status === 'fulfilled') setUsage(usageRes.value);
      } finally {
        if (active) setLoading(false);
      }
    }
    void loadDashboard();
    return () => {
      active = false;
    };
  }, []);

  const completedCount = projects.filter((p) => p.status === 'completed').length;
  const activeCount = projects.filter((p) =>
    p.status === 'queued' || p.status === 'generating' || p.status === 'rendering',
  ).length;
  const recentProjects = projects.slice(0, 5);

  return (
    <DashboardLayout>
      <div className="space-y-8">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-3xl font-extrabold tracking-tight">
              Welcome back, {user?.name || 'Creator'}!
            </h1>
            <p className="text-sm text-muted-foreground">
              Create video reels and manage your BYOK AI provider connections
            </p>
          </div>
          <Link href="/videos/new">
            <Button className="gap-2 shadow">
              <Sparkles className="h-4 w-4" />
              <span>Create Video</span>
            </Button>
          </Link>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium">Total Projects</CardTitle>
              <Film className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{loading ? '—' : projects.length}</div>
              <p className="text-xs text-muted-foreground">
                {loading ? 'Loading...' : `${completedCount} generated videos`}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium">Videos Generating</CardTitle>
              <Video className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{loading ? '—' : activeCount}</div>
              <p className="text-xs text-muted-foreground">Active worker jobs</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium">Connected Keys</CardTitle>
              <Key className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{loading ? '—' : connectedKeys}</div>
              <p className="text-xs text-muted-foreground">Active BYOK accounts</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium">Monthly API Spend</CardTitle>
              <Activity className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">
                {loading ? '—' : `$${(usage?.totalCostUsd ?? 0).toFixed(2)}`}
              </div>
              <p className="text-xs text-muted-foreground">
                {loading ? 'Loading...' : `${usage?.jobsThisMonth ?? 0} calls this month`}
              </p>
            </CardContent>
          </Card>
        </div>

        {loading ? (
          <Card className="p-8 text-center text-sm text-muted-foreground">
            Loading your video projects...
          </Card>
        ) : recentProjects.length === 0 ? (
          <Card className="p-8 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Sparkles className="h-6 w-6" />
            </div>
            <h3 className="mt-4 text-lg font-semibold">No video projects yet</h3>
            <p className="mx-auto mt-2 max-w-sm text-sm text-muted-foreground">
              Connect your AI provider API key, enter a text prompt, and start generating
              moving AI video reels.
            </p>
            <div className="mt-6 flex justify-center gap-4">
              <Link href="/settings/providers">
                <Button variant="outline" className="gap-2">
                  <Key className="h-4 w-4" />
                  <span>Connect API Key</span>
                </Button>
              </Link>
              <Link href="/videos/new">
                <Button className="gap-2">
                  <Sparkles className="h-4 w-4" />
                  <span>Create First Video</span>
                </Button>
              </Link>
            </div>
          </Card>
        ) : (
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-base font-semibold">Recent Projects</CardTitle>
              <Link href="/videos" className="text-xs font-medium text-primary hover:underline">
                View All →
              </Link>
            </CardHeader>
            <CardContent className="divide-y divide-border">
              {recentProjects.map((p) => (
                <Link
                  key={p.id}
                  href={`/videos/${p.id}`}
                  className="flex items-center justify-between gap-4 py-3 hover:opacity-80 transition"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{p.title}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {p.providerId} • {p.modelId} • {p.totalDurationSeconds || p.targetDurationSeconds}s • {p.aspectRatio}
                    </p>
                  </div>
                  <span className="shrink-0 rounded-full border border-border px-2.5 py-0.5 text-[11px] font-medium capitalize">
                    {p.status.replace('_', ' ')}
                  </span>
                </Link>
              ))}
            </CardContent>
          </Card>
        )}
      </div>
    </DashboardLayout>
  );
}
