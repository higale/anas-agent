import type { ReactNode } from 'react'

export function StatsDetails({ title, value, children }: { title: string; value?: ReactNode; children: ReactNode }) {
  return <div className="ui-stats-details">
    <strong><span>{title}</span>{value && <span>{value}</span>}</strong>
    {children}
  </div>
}

export function StatsRow({ label, value, detail }: { label: string; value: string; detail?: boolean }) {
  return <div className={detail ? 'context-meter-row context-meter-subrow' : 'context-meter-row'}>
    <span>{label}</span><span>{value}</span>
  </div>
}
