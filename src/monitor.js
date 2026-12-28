import pkg from '../package.json' with { type: 'json' }

export const runSlots = 6
export const recentLimit = 100

// The monitoring grant spans clients in this process. Explicitly construct
// aggregates so that even future fields on a run remain private by default.
export function monitor(runs) {
  const providers = ['openai', 'ollama'].map((provider) => ({
    provider,
    active: 0,
    pendingRequests: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    timedOut: 0,
    interrupted: 0,
    measuredTurns: 0,
    totalTokens: 0,
  }))
  for (const { info } of runs.records.values()) {
    const group = providers.find((p) => p.provider === info.provider)
    if (!group) continue
    if (!info.finishedAt) {
      group.active++
      group.pendingRequests += info.pendingRequests
    } else {
      switch (info.status) {
        case 'completed':
          group.completed++
          break
        case 'failed':
          group.failed++
          break
        case 'cancelled':
          group.cancelled++
          break
        case 'timed_out':
          group.timedOut++
          break
        case 'interrupted':
          group.interrupted++
          break
      }
      if (info.turnUsage?.totalTokens != null) {
        group.measuredTurns++
        group.totalTokens += info.turnUsage.totalTokens
      }
    }
  }
  return {
    serverVersion: pkg.version,
    sampledAt: new Date().toISOString(),
    capacity: runSlots,
    occupied: runs.pools.runs,
    recentLimit,
    providers,
  }
}
