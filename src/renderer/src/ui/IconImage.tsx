import type { CSSProperties } from 'react'
import type { IconImageTransform } from '@shared/iconImageEdit'
import { isSvgIcon } from '@shared/iconImage'

export function IconImage({ data, size, className, svgTransform }: {
  data: string; size: number; className?: string; svgTransform?: IconImageTransform
}) {
  if (isSvgIcon(data) && svgTransform) {
    const { crop, rotation } = svgTransform
    const rotated = rotation % 180 !== 0
    // Crop percentages describe the rotated source. The square viewport clips it
    // at any consumer size without rasterizing or rewriting the SVG document.
    return <span className={`ui-icon-image ui-icon-image-transformed${className ? ` ${className}` : ''}`}
      style={{ '--icon-image-size': `${size}px` } as CSSProperties} aria-hidden="true">
      <img src={data} alt="" draggable={false} style={{
        left: `${(50 - crop.x) / crop.width * 100}%`, top: `${(50 - crop.y) / crop.height * 100}%`,
        width: `${10000 / (rotated ? crop.height : crop.width)}%`,
        height: `${10000 / (rotated ? crop.width : crop.height)}%`,
        transform: `translate(-50%, -50%) rotate(${rotation}deg)`
      }} />
    </span>
  }
  return <img className={className ? `ui-icon-image ${className}` : 'ui-icon-image'} src={data}
    alt="" width={size} height={size} draggable={false} />
}
