import type { ReactNode } from 'react'

export function StatsDetails({ icon, title, value, children }: { icon?: ReactNode; title: string; value?: ReactNode; children: ReactNode }) {
  return <div className="ui-stats-details">
    <strong>
      {icon ? <span className="ui-stats-title">{icon}<span>{title}</span></span> : <span>{title}</span>}
      {value && <span>{value}</span>}
    </strong>
    {children}
  </div>
}

export function StatsRow({ label, value, detail }: { label: string; value: string; detail?: boolean }) {
  return <div className={detail ? 'context-meter-row context-meter-subrow' : 'context-meter-row'}>
    <span>{label}</span><span>{value}</span>
  </div>
}
