import { createLucideIcon } from 'lucide-react'

// Redrawn from the supplied reasoning SVG on the shared 24-unit icon canvas.
export const ReasoningIcon = createLucideIcon('Reasoning', [
  ['path', { d: 'M5.5 16V6.25a3.25 3.25 0 0 1 6.5 0v11.5a3.25 3.25 0 0 0 6.5 0V8', key: 'route' }],
  ['circle', { cx: '5.5', cy: '18.5', r: '2.5', key: 'start' }],
  ['circle', { cx: '18.5', cy: '5.5', r: '2.5', key: 'end' }]
])
