import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installation } from '../src/runtime.mjs'
import { Runtime } from './fixtures/rpc.mjs'

/** Drive the plugin through the local SDK, without an account, key or network endpoint. */
async function exercise(cwd, dir, config, resume = false) {
  const home = join(dir, 'harness')
  const patch = join(dir, 'replay.yml')
  const plugin = fileURLToPath(new URL('./fixtures/replay.mjs', import.meta.url))
  writeFileSync(patch, JSON.stringify([
    { id: 'skill-filesystem', config: { watch: false, customSkillDirs: [] } },
    { insert: [{ id: 'test-replay', name: plugin, config }] },
  ]))
  const env = process.env
  const finished = []
  const notify = (method, params) => {
    if (method === 'subagent.finished') finished.push(params)
  }
  let runtime
  try {
    // launch() snapshots process.env synchronously before spawning the SDK.
    process.env = { HOME: dir, PATH: env.PATH, DSHX_RUNTIME: env.DSHX_RUNTIME, DSHX_NODE: env.DSHX_NODE,
      DEEPSEEK_BASE_URL: 'http://127.0.0.1:1' }
    runtime = new Runtime({ cwd, dir, home, patch, mode: 'auto', sandbox: 'workspace-write' },
      notify)
  } finally {
    process.env = env
  }
  const timeout = setTimeout(() => runtime.child.kill('SIGKILL'), 25_000)
  try {
    const sessionId = 'test-orchestration'
    await runtime.request('initialize', { cwd, provider: 'deepseek-official', model: 'deepseek-flash' })
    if (resume) await runtime.request('session/resume', { sessionId })
    await runtime.request('session/query', { sessionId, contentBlocks: [{ type: 'text', text: 'lead-only-marker' }] })
    await runtime.request('session/wait', { sessionId })
    assert.equal(finished.length, resume ? 1 : 2)
    for (const result of finished) {
      assert.equal(result.parentSessionId, sessionId)
      assert.equal(result.status, 'ok')
      assert.equal(result.lastAssistantMessage[0].text, 'reported-evidence')
    }
  } finally {
    clearTimeout(timeout)
    await runtime.close()
  }
}

const traceEvents = file => readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))

test('dsh SDK limits parallelism, joins child results and preserves restrictions on cold resume', async t => {
  try { installation() } catch (error) {
    if (!error.message.includes('@deepseek-ai/dsh@')) throw error
    return t.skip(error.message)
  }
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dshx-orchestrator-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cwd = join(dir, 'workspace')
  mkdirSync(cwd)
  const outside = join(dir, 'outside')
  mkdirSync(outside)
  writeFileSync(join(outside, 'external.txt'), 'out-of-scope-marker')
  symlinkSync(outside, join(cwd, 'link'), 'dir')
  const trace = join(dir, 'trace.jsonl')
  writeFileSync(join(cwd, 'data.txt'), 'fixture-evidence')
  const assign = name => ({ name: 'subagent', args: { name, description: 'Inspect input', prompt: 'Read data.txt' } })
  await exercise(cwd, dir, {
    trace, probes: ['lead-only-marker', 'fixture-evidence', 'reported-evidence', 'read-only investigator', 'out-of-scope-marker'],
    turns: [[assign('explorer'), assign('reviewer'), assign('overflow')], 'Lead received evidence'],
    childTurns: [[
      { name: 'read', args: { file_path: 'data.txt' } },
      { name: 'glob', args: { pattern: '*.txt' } },
      { name: 'grep', args: { pattern: 'fixture' } },
      { name: 'glob', args: { path: outside, pattern: '*.txt' } },
      { name: 'grep', args: { path: 'link/external.txt', pattern: 'marker' } },
      { name: 'read', args: { file_path: '../outside/external.txt' } },
      { name: 'read_image', args: { file_path: 'link/external.txt' } },
      { name: 'write', args: { file_path: 'unexpected.txt', content: 'denied' } },
      assign('nested'),
    ], 'reported-evidence'],
  })
  const events = traceEvents(trace)
  const requests = events.filter(event => event.type === 'request')
  const results = events.filter(event => event.type === 'tool')
  const lead = requests.filter(e => !e.child)
  assert.ok(lead[0].tools.includes('write'))
  assert.ok(!lead[0].tools.includes('subagent_fork'))
  assert.ok(lead.at(-1).seen.includes('reported-evidence'))
  assert.equal(results.filter(event => event.code === 'ACTIVATION_LIMIT_REACHED').length, 1)
  assert.equal(results.filter(event => event.tool === 'subagent' && !event.error).length, 2)
  assert.ok(!requests.some(event => event.seen.includes('out-of-scope-marker')))
  assert.equal(existsSync(join(cwd, 'unexpected.txt')), false)
  const children = requests.filter(event => event.child && event.step === 0)
  assert.equal(children.length, 2)
  for (const child of children) {
    assert.deepEqual(child.tools.sort(), ['glob', 'grep', 'read', 'read_image'])
    assert.deepEqual(child.seen, ['read-only investigator'])
    assert.equal(child.provider, lead[0].provider)
    assert.equal(child.model, lead[0].model)
    assert.ok(requests.some(e => e.id === child.id && e.seen.includes('fixture-evidence')))
    const tools = results.filter(e => e.id === child.id)
    const names = selected => selected.map(e => e.tool).sort()
    assert.deepEqual(names(tools.filter(e => !e.error)), ['glob', 'grep', 'read'])
    assert.deepEqual(names(tools.filter(e => e.code === 'CHILD_PATH')), ['glob', 'grep', 'read', 'read_image'])
    assert.deepEqual(names(tools.filter(e => e.code === 'READ_ONLY_CHILD')), ['subagent', 'write'])
  }

  const followUp = join(dir, 'follow-up.jsonl')
  await exercise(cwd, dir, {
    trace: followUp,
    turns: [[{ name: 'send_message', args: { agent: 'reviewer', message: 'One more check.' } }], 'Review received'],
    childTurns: [[{ name: 'bash', args: { command: 'echo skipped' } }], 'reported-evidence'],
  }, true)
  const restored = traceEvents(followUp)
  const resumed = restored.find(event => event.child)
  assert.ok(children.some(child => child.id === resumed.id))
  assert.deepEqual(resumed.tools.sort(), ['glob', 'grep', 'read', 'read_image'])
  assert.ok(restored.some(event => event.tool === 'bash' && event.code === 'READ_ONLY_CHILD'))
})
