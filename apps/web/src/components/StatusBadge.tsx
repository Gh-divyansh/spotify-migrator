const STATUS_STYLES: Record<string, string> = {
  SUPPORTED: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  CONNECTED: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  COMPLETED: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  VERIFIED: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  MATCHED: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  APPROVED: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  RUNNING: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  PENDING: 'bg-zinc-700/40 text-zinc-300 border-zinc-600/40',
  PAUSED: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  AMBIGUOUS: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  PARTIALLY_COMPLETED: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  VERIFIED_WITH_WARNINGS: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  RESTRICTED_BY_TIER: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  TEMPORARILY_UNAVAILABLE: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  FAILED: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  PERMISSION_DENIED: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  CANCELLED: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  REJECTED: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  UNSUPPORTED: 'bg-zinc-800 text-zinc-400 border-zinc-700',
  NOT_YET_TESTED: 'bg-zinc-800 text-zinc-400 border-zinc-700',
  DISCONNECTED: 'bg-zinc-800 text-zinc-400 border-zinc-700',
};

export function StatusBadge({ status }: { status: string }) {
  const classes =
    STATUS_STYLES[status] ?? 'bg-zinc-800 text-zinc-300 border-zinc-700';
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${classes}`}
    >
      {status.replace(/_/g, ' ')}
    </span>
  );
}
