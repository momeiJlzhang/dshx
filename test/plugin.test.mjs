import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../plugin/orchestrator.mjs'

function install() {
  const hooks = {}, agents = new Map()
  const globals = new Map(['read', 'grep', 'write', 'bash'].map(name => [name, { name }]))
  apply({
    agents,
    on(key, fn) { hooks[key] = fn },
    workingDirectory: { get: session => session.directory ?? session.header.cwd },
    tools: {
      get: (name, agent) => agent?.local?.[name] ?? globals.get(name),
      guard(fn) { hooks.guard = fn },
    },
    systemPrompt: {
      getContextOrder: () => 1,
      context({ text }) { hooks.context = text },
    },
  })
  return {
    create(header = {}, options = {}) {
      const agent = {
        session: { header: { cwd: process.cwd(), ...header } }, options,
        ctx: { tools: { restrict: ({ allow }) => { agent.visible = allow } } },
      }
      hooks['agent/created']({ agent })
      return agent
    },
    guard: hooks.guard, context: hooks.context, agents, stream: hooks['llm/stream'],
  }
}

test('a root fork remains a writer, seeded subagents are rejected', () => {
  const { create, guard, context } = install()
  const lead = create({ isSeeded: true, parentSession: 'other' })
  assert.equal(lead.visible, undefined)
  assert.equal(context({ agent: lead }), '')
  assert.equal(guard({ agent: lead, name: 'write' }), undefined)
  assert.throws(() => create({ origin: 'subagent', isSeeded: true }), /without parent history/)
  assert.throws(() => create({ delegationDepth: 2 }, { subagentDepth: 0 }), /Only the lead/)
})

test('a reused child cannot send on an old route after the lead switches models or leaves',async()=>{
  const {create,agents,stream}=install()
  const route={provider:'deepseek-official',model:'deepseek-flash'}
  const lead=create(),child=create({origin:'subagent'})
  lead.model={current:()=>route}
  agents.set('lead',lead)
  agents.set('reader',child)
  child.session.header.parentSession='lead'
  const invoked=[]
  async function send(overrides={}) {
    const request={...route,...overrides,sessionId:'reader'}
    const events=[]
    for await (const e of stream(request,async function*(){
      invoked.push(request.model)
      yield {type:'fixture'}
    })) events.push(e)
    return events[0]
  }
  assert.equal((await send()).type,'fixture')
  for (const fields of [{provider:'other'},{model:'old-route'}, {model:undefined}]) {
    assert.equal((await send(fields)).reason.failure.code,'INVALID_REQUEST')
  }
  agents.delete('lead')
  assert.equal((await send()).reason.failure.code,'INVALID_REQUEST')
  assert.deepEqual(invoked,['deepseek-flash'])
})

test('child permissions survive resume, unknown and shadowing tools fail closed', () => {
  const { create, guard, context } = install()
  for (const agent of [create({ delegationDepth: 1 }), create({ origin: 'subagent' }), create({}, { subagentDepth: 1 })]) {
    assert.deepEqual(agent.visible, ['read', 'grep'])
    assert.ok(context({ agent }).includes('read-only'))
    assert.equal(guard({ agent, name: 'read', arguments: { file_path: 'plugin/orchestrator.mjs' } }), undefined)
    agent.local = { read: { name: 'read' } }
    for (const name of ['read', 'glob', 'write', 'bash', 'send_message', 'subagent', 'future_tool']) {
      assert.equal(guard({ name, agent }).info.code, 'READ_ONLY_CHILD')
    }
  }
})

test('read and search paths stay in the original workspace across symlinks and directory changes', t => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'dshx-paths-')))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const cwd = join(tmp, 'project')
  const outside = join(tmp, 'project-other')
  mkdirSync(join(cwd, 'src'), { recursive: true })
  mkdirSync(join(outside, 'src'), { recursive: true })
  symlinkSync(join(outside, 'src'), join(cwd, 'link'), 'dir')
  writeFileSync(join(cwd, 'data.txt'), 'project')
  writeFileSync(join(outside, 'data.txt'), 'sibling')
  const { create, guard } = install()
  const agent = create({ origin: 'subagent', cwd })
  const check = (name, path) => guard({ agent, name, arguments: { file_path: path, path } })?.info.code
  for (const tool of ['read', 'grep']) {
    assert.equal(check(tool, 'data.txt'), undefined)
    assert.equal(check(tool, join(cwd, 'data.txt')), undefined)
    assert.equal(check(tool, '../project-other/data.txt'), 'CHILD_PATH')
    assert.equal(check(tool, join(outside, 'data.txt')), 'CHILD_PATH')
    assert.equal(check(tool, 'link/../data.txt'), 'CHILD_PATH')
    assert.equal(check(tool, '~/data.txt'), 'CHILD_PATH')
    assert.equal(check(tool, 'missing'), 'CHILD_PATH')
  }
  agent.session.directory = join(cwd, 'src')
  assert.equal(check('read', '../data.txt'), undefined)
  agent.session.directory = outside
  assert.equal(check('grep'), 'CHILD_PATH')
  assert.equal(check('read', 'data.txt'), 'CHILD_PATH')
  const lead = create({ cwd })
  lead.session.directory = outside
  assert.equal(guard({ agent: lead, name: 'subagent' }).info.code, 'CHILD_DIRECTORY')
  assert.equal(guard({ agent: lead, name: 'read' }), undefined)
})

test('lead delegates standalone tasks using inherited route and directory', () => {
  const { create, guard } = install()
  const agent = create()
  const check = overrides => guard({ agent, name: 'subagent', arguments: {
    description: 'check validation', prompt: 'Inspect parser.mjs and cite affected lines.', ...overrides,
  } })?.info.code
  assert.equal(check(), undefined)
  assert.equal(check({ cwd: '.' }), undefined)
  assert.equal(check({ cwd: '../elsewhere' }), 'CHILD_DIRECTORY')
  assert.equal(check({ prompt: ' ' }), 'EMPTY_ASSIGNMENT')
  assert.equal(check({ description: '' }), 'EMPTY_ASSIGNMENT')
  for (const option of ['agent_preset', 'provider', 'model', 'reasoning_effort']) {
    assert.equal(check({ [option]: 'alternate' }), 'CHILD_ROUTE')
  }
  for (const name of ['subagent_fork', 'subagent_codex', 'workflow', 'plugin_manager']) {
    assert.equal(guard({ agent, name }).info.code, 'UNSUPPORTED_DISPATCH')
  }
})
