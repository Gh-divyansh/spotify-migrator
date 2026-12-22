'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Link2, ShieldAlert, Unlink, UserCircle2 } from 'lucide-react';
import { ConfirmModal } from '@/components/ConfirmModal';
import { StatusBadge } from '@/components/StatusBadge';
import { StepGuideStrip } from '@/components/StepGuideStrip';
import { Toast, type ToastMessage } from '@/components/Toast';
import { apiFetch, getCached, getConnectUrl, invalidateCache, setCached } from '@/lib/api';
import type { ApiCapabilityRow, CapabilitiesResponse, PublicAccount } from '@/types/api';

type CapFilter = 'ALL' | 'SUPPORTED' | 'ATTENTION' | 'UNSUPPORTED';

function AccountsContent() {
  const searchParams = useSearchParams();
  const [accounts, setAccounts] = useState<PublicAccount[]>(
    () => getCached<{ accounts: PublicAccount[] }>('accounts')?.accounts ?? [],
  );
  const [capabilities, setCapabilities] = useState<CapabilitiesResponse | null>(
    () => getCached<CapabilitiesResponse>('capabilities') ?? null,
  );
  const [capFilter, setCapFilter] = useState<CapFilter>('ALL');
  const [confirmDisconnect, setConfirmDisconnect] = useState<'source' | 'destination' | null>(null);
  const [busyRole, setBusyRole] = useState<string | null>(null);
  const [checkingCaps, setCheckingCaps] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const load = async (force = false) => {
    if (!force && getCached('accounts') && getCached('capabilities')) {
      return;
    }
    try {
      const [accRes, capRes] = await Promise.all([
        apiFetch<{ accounts: PublicAccount[] }>('/accounts'),
        apiFetch<CapabilitiesResponse>('/capabilities'),
      ]);
      setCached('accounts', accRes);
      setCached('capabilities', capRes);
      setAccounts(accRes.accounts);
      setCapabilities(capRes);
    } catch (err) {
      setToast({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to load accounts.',
      });
    }
  };

  useEffect(() => {
    const statusParam = searchParams.get('status');
    const roleParam = searchParams.get('role');
    const codeParam = searchParams.get('code');
    if (statusParam === 'connected' && roleParam) {
      setToast({
        kind: 'success',
        text: `Connected ${roleParam.toUpperCase()} Spotify account.`,
      });
      void load(true);
      return;
    }
    if (statusParam === 'error') {
      setToast({
        kind: 'error',
        text: `Spotify authorization failed (${codeParam ?? 'unknown_error'}).`,
      });
    }
    void load(false);
  }, [searchParams]);

  const performDisconnect = async (role: 'source' | 'destination') => {
    setBusyRole(role);
    try {
      await apiFetch(`/accounts/${role}`, { method: 'DELETE' });
      invalidateCache('accounts', 'capabilities', 'preview');
      setToast({
        kind: 'success',
        text: `Disconnected ${role.toUpperCase()} account and wiped stored OAuth credentials.`,
      });
      await load(true);
    } catch (err) {
      setToast({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to disconnect account.',
      });
    } finally {
      setBusyRole(null);
      setConfirmDisconnect(null);
    }
  };

  const checkCapabilities = async () => {
    setCheckingCaps(true);
    try {
      const res = await apiFetch<CapabilitiesResponse>('/capabilities/check', {
        method: 'POST',
      });
      setCached('capabilities', res);
      setCapabilities(res);
      setToast({
        kind: 'success',
        text: 'API capabilities probed safely without modifying Spotify data.',
      });
    } catch (err) {
      setToast({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Capability check failed.',
      });
    } finally {
      setCheckingCaps(false);
    }
  };

  const filterCaps = (rows: ApiCapabilityRow[]): ApiCapabilityRow[] => {
    if (capFilter === 'ALL') return rows;
    if (capFilter === 'SUPPORTED') return rows.filter((r) => r.status === 'SUPPORTED');
    if (capFilter === 'UNSUPPORTED') return rows.filter((r) => r.status === 'UNSUPPORTED');
    return rows.filter(
      (r) =>
        r.status === 'PERMISSION_DENIED' ||
        r.status === 'RESTRICTED_BY_TIER' ||
        r.status === 'TEMPORARILY_UNAVAILABLE' ||
        r.status === 'NOT_YET_TESTED',
    );
  };

  const groupedCapabilities = capabilities
    ? [
        {
          title: 'Read Probes (Live GET checks)',
          rows: filterCaps(
            capabilities.capabilities.filter(
              (c) => c.httpMethod === 'GET' && c.status !== 'UNSUPPORTED',
            ),
          ),
        },
        {
          title: 'Write Capabilities (Scope check only — non-mutating)',
          rows: filterCaps(
            capabilities.capabilities.filter(
              (c) =>
                c.httpMethod === 'POST' ||
                c.httpMethod === 'PUT' ||
                c.httpMethod === 'DELETE',
            ),
          ),
        },
        {
          title: 'Unsupported by Spotify Web API',
          rows: filterCaps(
            capabilities.capabilities.filter((c) => c.httpMethod === 'NONE'),
          ),
        },
      ].filter((group) => group.rows.length > 0)
    : [];

  const roles: Array<{ role: 'SOURCE' | 'DESTINATION'; title: string; subtitle: string }> = [
    { role: 'SOURCE', title: 'Source Account (Old)', subtitle: 'Strictly read-only during scan and matching.' },
    { role: 'DESTINATION', title: 'Destination Account (New)', subtitle: 'Target account for migrated playlists and library items.' },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Account Connections</h1>
        <p className="mt-1 text-sm text-zinc-400">
          Authenticate two separate Spotify accounts using OAuth 2.0 + PKCE and verify API access.
        </p>
      </div>

      <StepGuideStrip
        stepLabel="Steps 1 & 2"
        summary="Link both accounts independently, then probe capabilities before scanning."
        details={[
          'Both accounts must be allowlisted in your Spotify Developer Dashboard (Personal Tier cap: 5 users).',
          'Connecting the same Spotify user to both roles is blocked with HTTP 409.',
          'Write endpoints are verified by OAuth scope check only so nothing is modified during testing.',
        ]}
      />

      <div className="grid gap-4 md:grid-cols-2">
        {roles.map(({ role, title, subtitle }) => {
          const account = accounts.find((a) => a.role === role);
          const lower = role.toLowerCase() as 'source' | 'destination';
          return (
            <section
              key={role}
              className="flex flex-col justify-between rounded-xl border border-zinc-800 bg-[#121216] p-5"
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-zinc-100">{title}</h2>
                    <p className="mt-0.5 text-xs text-zinc-400">{subtitle}</p>
                  </div>
                  <StatusBadge status={account?.isConnected ? 'CONNECTED' : 'DISCONNECTED'} />
                </div>

                <div className="mt-5 flex items-center gap-3">
                  {account?.profileImageUrl ? (
                    <img
                      src={account.profileImageUrl}
                      alt={account.displayName ?? account.spotifyUserId}
                      className="h-12 w-12 rounded-full border border-zinc-700 object-cover"
                    />
                  ) : (
                    <UserCircle2 className="h-12 w-12 text-zinc-600" />
                  )}
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-zinc-100">
                      {account?.isConnected
                        ? (account.displayName ?? 'Unnamed Spotify user')
                        : 'No account linked'}
                    </div>
                    <div className="truncate text-xs text-zinc-500">
                      {account?.isConnected
                        ? `ID: ${account.spotifyUserId}${account.product ? ` · ${account.product}` : ''}`
                        : 'OAuth credentials not stored'}
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-6 flex flex-wrap gap-2">
                <a
                  href={getConnectUrl(lower)}
                  className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-emerald-400"
                >
                  <Link2 className="h-4 w-4" />
                  {account?.isConnected ? 'Reconnect' : 'Connect'}
                </a>
                {account?.isConnected && (
                  <button
                    type="button"
                    onClick={() => setConfirmDisconnect(lower)}
                    disabled={busyRole === lower}
                    className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                  >
                    <Unlink className="h-4 w-4" />
                    Disconnect
                  </button>
                )}
              </div>
            </section>
          );
        })}
      </div>

      <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-zinc-100">API Capabilities</h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              {capabilities
                ? `${capabilities.summary.supported} supported · ${capabilities.summary.unsupported} unsupported · ${capabilities.summary.permissionDenied + capabilities.summary.restrictedByTier} restricted`
                : 'Safe read-only probes reflecting 2026 Personal Tier limits.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void checkCapabilities()}
            disabled={checkingCaps}
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
          >
            <ShieldAlert className="h-4 w-4 text-emerald-400" />
            {checkingCaps ? 'Probing...' : 'Test Capabilities'}
          </button>
        </div>

        <div className="mt-4 flex flex-wrap gap-1.5">
          {(['ALL', 'SUPPORTED', 'ATTENTION', 'UNSUPPORTED'] as CapFilter[]).map((pill) => (
            <button
              key={pill}
              type="button"
              onClick={() => setCapFilter(pill)}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                capFilter === pill
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {pill === 'ALL'
                ? 'All'
                : pill === 'SUPPORTED'
                  ? 'Supported'
                  : pill === 'ATTENTION'
                    ? 'Needs attention'
                    : 'Unsupported'}
            </button>
          ))}
        </div>

        {groupedCapabilities.length > 0 ? (
          <div className="mt-5 space-y-5">
            {groupedCapabilities.map((group) => (
              <div key={group.title}>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                  {group.title}
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-zinc-800 text-zinc-400">
                      <tr>
                        <th className="py-2 pr-4 font-medium">Role</th>
                        <th className="py-2 pr-4 font-medium">Capability</th>
                        <th className="hidden py-2 pr-4 font-medium md:table-cell">Endpoint</th>
                        <th className="py-2 pr-4 font-medium">Status</th>
                        <th className="hidden py-2 font-medium lg:table-cell">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/70">
                      {group.rows.map((cap) => (
                        <tr key={`${cap.accountRole}-${cap.capabilityKey}`}>
                          <td className="py-2.5 pr-4 font-medium text-zinc-300">
                            {cap.accountRole}
                          </td>
                          <td className="py-2.5 pr-4 font-mono text-zinc-200">
                            {cap.capabilityKey}
                          </td>
                          <td className="hidden py-2.5 pr-4 font-mono text-zinc-400 md:table-cell">
                            {cap.endpoint}
                          </td>
                          <td className="py-2.5 pr-4">
                            <StatusBadge status={cap.status} />
                          </td>
                          <td className="hidden py-2.5 text-zinc-400 lg:table-cell">
                            {cap.details ?? '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="mt-4 text-xs text-zinc-500">
            {capabilities && capabilities.capabilities.length > 0
              ? 'No capabilities match the selected filter.'
              : 'No capability checks recorded yet. Click “Test Capabilities” after connecting accounts.'}
          </p>
        )}
      </section>

      <ConfirmModal
        open={confirmDisconnect !== null}
        title={`Disconnect ${confirmDisconnect?.toUpperCase() ?? ''} account?`}
        description="This permanently deletes the encrypted OAuth credentials stored locally for this account. Historical snapshots and migration reports are preserved."
        confirmLabel="Disconnect"
        busy={busyRole !== null}
        onCancel={() => setConfirmDisconnect(null)}
        onConfirm={() => {
          if (confirmDisconnect) void performDisconnect(confirmDisconnect);
        }}
      />

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}

export default function AccountsPage() {
  return (
    <Suspense fallback={<div className="text-sm text-zinc-400">Loading accounts...</div>}>
      <AccountsContent />
    </Suspense>
  );
}
