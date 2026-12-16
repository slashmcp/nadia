// Core selection flag (Nadia Core rebuild, Phase 0).
//
// Server-side, per-request flag that will select between the legacy
// in-app agent implementation and the new Helsinki core
// (https://core.seller.glazyr.com). Phase 0 ships the flag dark:
// it defaults to 'legacy' for everyone, and the 'core' path is not
// wired yet — both modes currently execute the legacy implementation.
// Later phases flip traffic through this one resolution point.
//
// Resolution order:
//   1. Per-request header `x-nadia-core-mode: core|legacy`, honored
//      only when NADIA_CORE_CANARY=on (internal canary/testing).
//   2. Env NADIA_CORE_MODE ('core' | 'legacy').
//   3. Default: 'legacy'.

export type CoreMode = 'legacy' | 'core'

export function resolveCoreMode(request?: Request): CoreMode {
  if (process.env.NADIA_CORE_CANARY === 'on' && request) {
    const header = request.headers.get('x-nadia-core-mode')
    if (header === 'core') return 'core'
    if (header === 'legacy') return 'legacy'
  }
  return process.env.NADIA_CORE_MODE === 'core' ? 'core' : 'legacy'
}
