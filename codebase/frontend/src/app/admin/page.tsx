'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  fetchAdminDashboard,
  fetchAdminUsers,
  fetchAdminJobs,
  fetchAdminAuditLogs,
  toggleProviderKillswitch,
  updateAdminUserStatus,
  AdminDashboardStats,
  AdminProviderItem,
  AdminUserItem,
  AdminJobItem,
  AdminAuditLogItem,
} from '../../lib/api/admin';
import { OverviewTab } from '../../components/admin/overview-tab';
import { UsersTab } from '../../components/admin/users-tab';
import { JobsTab } from '../../components/admin/jobs-tab';
import { AuditTab } from '../../components/admin/audit-tab';

export default function AdminPage(): React.JSX.Element {
  const [activeTab, setActiveTab] = useState<'overview' | 'users' | 'jobs' | 'audit'>('overview');
  const [stats, setStats] = useState<AdminDashboardStats | null>(null);
  const [providers, setProviders] = useState<AdminProviderItem[]>([]);
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [jobs, setJobs] = useState<AdminJobItem[]>([]);
  const [logs, setLogs] = useState<AdminAuditLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);

  const loadAdminData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const [dash, usersData, jobsData, auditData] = await Promise.all([
        fetchAdminDashboard(),
        fetchAdminUsers(20, 0),
        fetchAdminJobs(20, 0),
        fetchAdminAuditLogs(20, 0),
      ]);

      setStats(dash.stats);
      setProviders(dash.providers);
      setUsers(usersData.users);
      setJobs(jobsData.jobs);
      setLogs(auditData.logs);
    } catch (err: unknown) {
      setStats(null);
      setProviders([]);
      setUsers([]);
      setJobs([]);
      setLogs([]);
      setError(err instanceof Error ? err.message : 'Failed to load administration console data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAdminData();
  }, [loadAdminData]);

  const handleToggleKillswitch = async (providerId: string, currentStatus: boolean) => {
    try {
      setActionLoading(providerId);
      setError(null);
      const res = await toggleProviderKillswitch(providerId, !currentStatus, 'Admin killswitch toggle');
      setProviders((prev) => prev.map((p) => (p.providerId === providerId ? { ...p, isEnabled: res.isEnabled } : p)));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to toggle provider killswitch');
    } finally {
      setActionLoading(null);
    }
  };

  const handleToggleUserStatus = async (userId: string, currentStatus: string) => {
    try {
      setActionLoading(userId);
      setError(null);
      const nextStatus = currentStatus === 'active' ? 'suspended' : 'active';
      const updated = await updateAdminUserStatus(userId, nextStatus);
      setUsers((prev) => prev.map((u) => (u._id === userId ? { ...u, status: updated.status } : u)));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update user status');
    } finally {
      setActionLoading(null);
    }
  };

  if (loading) {
    return (
      <div className="container mx-auto py-16 text-center text-slate-400">
        <p className="animate-pulse">Loading administration console...</p>
      </div>
    );
  }

  return (
    <div className="container mx-auto px-4 py-8 max-w-6xl">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-8">
        <div>
          <h1 className="text-3xl font-bold text-white tracking-tight">Platform Administration</h1>
          <p className="text-sm text-slate-400 mt-1">Global monitoring, provider killswitches, user access, and audit trail.</p>
        </div>
      </div>

      {error && (
        <div className="p-4 mb-6 rounded-lg bg-red-900/30 border border-red-800 text-red-300 text-sm flex items-center justify-between gap-4">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void loadAdminData()}
            className="px-3 py-1 rounded bg-red-800/60 hover:bg-red-700/60 text-white text-xs font-medium transition"
          >
            Retry
          </button>
        </div>
      )}

      {!error && (
        <>
          <div className="flex border-b border-slate-800 space-x-6 mb-8">
            {[
              { id: 'overview', label: 'Overview & Killswitches' },
              { id: 'users', label: 'User Management' },
              { id: 'jobs', label: 'Job Diagnostics' },
              { id: 'audit', label: 'Security Audit Trail' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id as typeof activeTab)}
                className={`pb-3 text-sm font-semibold transition border-b-2 ${
                  activeTab === tab.id
                    ? 'text-indigo-400 border-indigo-500'
                    : 'text-slate-400 border-transparent hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {activeTab === 'overview' && stats && (
            <OverviewTab
              stats={stats}
              providers={providers}
              onToggleKillswitch={handleToggleKillswitch}
              loadingKillswitch={actionLoading}
            />
          )}

          {activeTab === 'users' && (
            <UsersTab
              users={users}
              onToggleStatus={handleToggleUserStatus}
              loadingAction={actionLoading}
            />
          )}

          {activeTab === 'jobs' && <JobsTab jobs={jobs} />}
          {activeTab === 'audit' && <AuditTab logs={logs} />}
        </>
      )}
    </div>
  );
}
