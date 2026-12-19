'use client'

import { useId } from 'react'
import { formatChartValue, type ChartSpec } from '@/lib/chart'

interface NadiaChartProps {
  spec: ChartSpec
}

function BarChart({ spec }: NadiaChartProps) {
  const maxAbs = Math.max(...spec.values.map((value) => Math.abs(value)), 0)

  return (
    <div className="nadia-chart-bars" role="list" aria-label={spec.title}>
      {spec.labels.map((label, index) => {
        const value = spec.values[index]
        const pct = maxAbs === 0 ? 0 : value === 0 ? 0 : Math.max(3, (Math.abs(value) / maxAbs) * 100)
        return (
          <div key={`${label}-${index}`} className="nadia-chart-bar-row" role="listitem">
            <div className="nadia-chart-bar-meta">
              <span className="nadia-chart-bar-label">{label}</span>
              <span className="nadia-chart-bar-value">{formatChartValue(value, spec.unit)}</span>
            </div>
            <div className="nadia-chart-bar-track" aria-hidden="true">
              <div className="nadia-chart-bar-fill" style={{ width: `${pct}%` }} />
            </div>
          </div>
        )
      })}
    </div>
  )
}

function LineChart({ spec }: NadiaChartProps) {
  const gradId = useId().replace(/:/g, '')
  const count = spec.labels.length
  const svgWidth = Math.max(340, count * 76)
  const svgHeight = 200
  const padTop = 36
  const padBottom = 42
  const padX = 40
  const plotWidth = svgWidth - padX * 2
  const plotHeight = svgHeight - padTop - padBottom

  const minVal = Math.min(...spec.values)
  const maxVal = Math.max(...spec.values)
  const span = maxVal - minVal

  const points = spec.values.map((value, index) => {
    const x = count === 1 ? svgWidth / 2 : padX + (index / (count - 1)) * plotWidth
    const ratio = span === 0 ? 0.5 : (value - minVal) / span
    const y = padTop + (1 - ratio) * plotHeight
    return { x, y, value, label: spec.labels[index] }
  })

  const linePoints = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
  const baselineY = padTop + plotHeight
  const areaPoints = [
    `${points[0].x.toFixed(1)},${baselineY.toFixed(1)}`,
    linePoints,
    `${points[points.length - 1].x.toFixed(1)},${baselineY.toFixed(1)}`,
  ].join(' ')

  const guideYs = [padTop, padTop + plotHeight / 2, baselineY]

  return (
    <div className="nadia-chart-line-scroll">
      <svg
        className="nadia-chart-line-svg"
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        style={{ minWidth: count > 5 ? `${svgWidth}px` : undefined }}
        role="img"
        aria-label={`${spec.title}: ${spec.labels.map((label, i) => `${label} ${formatChartValue(spec.values[i], spec.unit)}`).join(', ')}`}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#48d5a2" stopOpacity="0.24" />
            <stop offset="100%" stopColor="#48d5a2" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {guideYs.map((gy, idx) => (
          <line
            key={idx}
            x1={padX - 10}
            y1={gy}
            x2={svgWidth - padX + 10}
            y2={gy}
            stroke="rgba(255,255,255,0.12)"
            strokeWidth="1"
            strokeDasharray={idx === 2 ? undefined : '4 4'}
          />
        ))}

        <polygon points={areaPoints} fill={`url(#${gradId})`} />
        <polyline
          points={linePoints}
          fill="none"
          stroke="#48d5a2"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {points.map((point, index) => (
          <g key={`${point.label}-${index}`}>
            <circle cx={point.x} cy={point.y} r={5.5} fill="#0d1011" stroke="#48d5a2" strokeWidth="2.5" />
            <text
              x={point.x}
              y={point.y - 12}
              textAnchor="middle"
              fill="#f5f7f6"
              fontSize="13"
              fontWeight="700"
            >
              {formatChartValue(point.value, spec.unit)}
            </text>
            <text
              x={point.x}
              y={svgHeight - 14}
              textAnchor="middle"
              fill="rgba(245,247,246,0.85)"
              fontSize="13"
              fontWeight="600"
            >
              {point.label}
            </text>
          </g>
        ))}
      </svg>
    </div>
  )
}

export function NadiaChart({ spec }: NadiaChartProps) {
  return (
    <figure className="nadia-chart" data-chart-type={spec.type} aria-label={spec.title}>
      <figcaption className="nadia-chart-header">
        <span className="nadia-chart-title">{spec.title}</span>
        {spec.unit && <span className="nadia-chart-unit">{spec.unit}</span>}
      </figcaption>
      {spec.type === 'bar' ? <BarChart spec={spec} /> : <LineChart spec={spec} />}
      {spec.source && <p className="nadia-chart-source">{spec.source}</p>}
    </figure>
  )
}
