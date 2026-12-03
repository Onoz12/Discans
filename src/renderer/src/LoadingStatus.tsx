export default function LoadingStatus({ label }: { label: string }) {
  return (
    <div
      className="mb-4 rounded-xl border border-white/10 bg-panel px-4 py-3"
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center gap-2 text-xs text-muted">
        <span className="loading-spinner" aria-hidden="true" />
        {label}
      </div>
      <div className="mt-3 space-y-2" aria-hidden="true">
        <div className="loading-skeleton h-2 w-3/4 rounded" />
        <div className="loading-skeleton h-2 w-1/2 rounded" />
      </div>
    </div>
  )
}
