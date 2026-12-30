/** Keyless dsh test plugin. Install only through a temporary test overlay. */
import { appendFileSync, existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

export const name = 'test-replay'
export const inject = ['llm', 'agents', 'tools', 'goals']

/** A turn is a reply string or a batch of { name, args } tool calls. */
export function apply(ctx, { turns, childTurns, trace, probes = [], usage }) {
  const steps = new Map()
  const record = event => {
    if (trace) appendFileSync(trace, JSON.stringify(event) + '\n', { mode: 0o600 })
  }
  ctx.on('tools/result', (exec, result) => {
    record({ type: 'tool', id: exec.agent?.id, tool: exec.name, error: result.isError, code: result.error?.info?.code })
  })
  ctx.on('llm/stream', async function* ({ messages, tools, sessionId, purpose, provider, model, signal }) {
    const child = ctx.agents.get(sessionId)?.session.header.origin === 'subagent'
    const step = steps.get(sessionId) ?? 0
    const sequence = child ? childTurns : turns
    const entry = purpose ? 'Test metadata' : sequence?.[step] ?? sequence?.at(-1)
    const response = entry?.hold ? entry.reply : entry
    const counts = !purpose && (Array.isArray(usage) ? usage[step] : usage)
    if (!purpose) {
      steps.set(sessionId, step + 1)
      const history = probes.length ? JSON.stringify(messages) : ''
      record({ type: 'request', id: sessionId, step, child, provider, model,
        tools: tools?.map(tool => tool.name), seen: probes.filter(word => history.includes(word)) })
    }
    if (entry==='held-fixture' || entry?.hold) {
      const until=Date.now()+18000
      while (!existsSync(trace+'.release') && Date.now()<until) {
        if (entry?.hold==='live') signal?.throwIfAborted()
        await delay(30)
      }
      if (!existsSync(trace+'.release')) throw new Error('Timed out waiting for the test driver')
    }
    if (typeof response === 'string') {
      if (response === 'progress-fixture') yield {type:'reasoning-delta',index:0,text:'fixture-private-thought'}
      yield { type: 'text-delta', index: response === 'progress-fixture' ? 1 : 0, text: response }
      if (counts) yield { type:'usage', usage:counts }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    if (!Array.isArray(response) || step >= sequence.length) throw new Error('Replay needs a final text response')
    for (const [index, { name, args:original }] of response.entries()) {
      const args = { ...original }
      if (name === 'update_goal' && args.action === 'complete') {
        const { id, revision } = ctx.goals.get(ctx.agents.get(sessionId))
        Object.assign(args, { goal_id:id, revision })
      }
      yield { type: 'tool-call-delta', id: `call-${step}-${index}`, index, name, argumentsDelta: JSON.stringify(args) }
    }
    if (counts) yield { type:'usage', usage:counts }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  })
}
