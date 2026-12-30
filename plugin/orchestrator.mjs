/** One writer and fresh, read-only investigators on dsh's managed spawn backend. */
import { persona } from '../src/strategy.mjs'
import { assertPersonalWorkspace,companyRoots,assertPersonalSkills,skillBoundaryError } from '../src/project-boundary.mjs'
import { realpathSync } from 'node:fs'
import { isAbsolute, relative, sep } from 'node:path'

export const name = 'orchestrator'
export const inject = ['tools', 'subagents', 'systemPrompt', 'workingDirectory', 'agents', 'llm']

const inspection = ['read', 'read_image', 'glob', 'grep']
const blocked = new Set(['workflow', 'plugin_manager'])

function depth(agent) {
  const { origin, delegationDepth } = agent.session.header
  return Math.max(origin === 'subagent' ? 1 : 0, delegationDepth ?? 0, agent.options.subagentDepth ?? 0)
}

function deny(code, reason) {
  return { reason, info: { name: 'OrchestrationError', code } }
}

// tools.restrict only covers inherited tools. Desktop's CUA integration can
// register tools directly on a child after creation. Filter the live registry
// at that child's own scope as well, without changing the parent's tool list.
function inspectionRegistry(allowed) {
  let source
  return {
    include(registry) {
      source=registry
      return ()=>{ source=undefined }
    },
    get(name,scope) {
      const pinned=allowed.get(name)
      if (pinned && pinned===source?.get(name,scope)) return pinned
    },
    getAll(scope) {
      return source?.getAll(scope).filter(tool=>allowed.get(tool.name)===tool) ?? []
    }
  }
}

// dsh's file sandbox governs writes. Restrict delegated reads at tool admission
// to the original, canonical SDK workspace, even after a working_directory change.
// Keep ".." in the physical path until realpath resolves any symlink before it.
function inWorkspace(ctx, { session }, path) {
  const root = session.header.cwd
  if (!root || typeof path !== 'string' || !path.trim() || /^~([/\\]|$)/u.test(path)) return false
  const target = isAbsolute(path) ? path : ctx.workingDirectory.get(session) + sep + path
  let physical
  try {
    physical = realpathSync.native(target)
  } catch {
    // Broken links, inaccessible files and absent paths cannot be admitted.
    return false
  }
  const local = relative(root, physical)
  return !isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep)
}

function delegationError(args) {
  if (typeof args?.description !== 'string' || !args.description.trim() ||
      typeof args.prompt !== 'string' || !args.prompt.trim()) {
    return deny('EMPTY_ASSIGNMENT', 'Give a short description and a self-contained prompt with scope and expected evidence.')
  }
  if (args.cwd !== undefined && args.cwd !== '.') {
    return deny('CHILD_DIRECTORY', 'Omit cwd to inherit the current workspace. Put the files to inspect in the prompt.')
  }
  if (['provider', 'model', 'reasoning_effort', 'agent_preset'].some(key => Object.hasOwn(args, key))) {
    return deny('CHILD_ROUTE', 'Omit model and preset overrides. Children inherit the lead’s DeepSeek route.')
  }
}

/**
 * The native subagent service owns concurrency slots, cancellation, follow-up
 * activation and delivery. Restrict tools before the first step, including on
 * cold resume. A separate guard also covers scoped and late registrations.
 */
export function apply(ctx, { desktop = false, daily=false, standardGate } = {}) {
  // Desktop events can cross preset scopes. Apply the policy only to
  // sessions that have opted in through the Sender or the DSHX preset.
  const selected=agent=>{
    if(!daily)return true
    const preset=agent?.ctx?.get('agentPresets')?.composedPreset(agent.ctx)
    if(standardGate)return preset==='standard' && standardGate(agent)
    if(preset!=='dshx')return false
    return agent.ctx.get('dshxRoleState')?.scheduler?.policy(agent)??true
  }
  const investigators=new Map()
  if (daily) {
    ctx.on('subagent/start',info=>{
      if (info.local && selected(ctx.agents.get(info.parentSessionId)))
        investigators.set(info.runId,{id:info.id,parent:info.parentSessionId})
    })
    ctx.on('subagent/end',info=>investigators.delete(info.runId))
  }
  const active=parent=>Array.from(investigators.values()).filter(row=>row.parent===parent)
  // A native desktop window can outlive a binding change. Check again at
  // model and tool boundaries, including follow-up calls within the same turn.
  const blockedProject = '项目通道已变化。请关闭个人会话，在绑定的公司窗口重新打开项目。'
  function personal(agent,checkCurrent=true) {
    const cwd=agent?.session?.header?.cwd
    const roots=new Set()
    if (cwd) roots.add(cwd)
    else if (!desktop) roots.add(process.cwd())
    try {
      if (agent && checkCurrent) {
        const current=ctx.workingDirectory.get(agent.session)
        if (current) roots.add(current)
      }
      const protectedRoots=companyRoots()
      for (const root of roots) assertPersonalWorkspace(root,protectedRoots)
      return true
    } catch { return false }
  }
  async function skillsAllowed(agent,signal) {
    if (!agent) return true
    try {
      const roots=companyRoots()
      if (!roots.length) return true
      const service=ctx.get('skills')
      const cwd=ctx.workingDirectory.get(agent.session) || agent.session.header.cwd
      const snapshot=await service.snapshot({cwd,scope:agent,signal})
      if (!snapshot.complete) return false
      assertPersonalSkills(snapshot.skills,roots)
      return true
    } catch { return false }
  }
  ctx.on('agent/pre-step',async ({agent,signal},next)=>{
    if (!selected(agent)) return next()
    if (daily && depth(agent)>0 && active(agent.session.header.parentSession).findIndex(row=>row.id===agent.id)>=2)
      throw Error('当前会话已有两位调查员，请等待汇报后再分工。')
    if (!personal(agent)) throw new Error(blockedProject)
    const decision=await next()
    if (!personal(agent)) throw new Error(blockedProject)
    if (!await skillsAllowed(agent,signal)) throw new Error(skillBoundaryError)
    return decision
  },{prepend:true})
  const missingRoute='无法核对子代理的主控模型'
  function parentRoute(parent) {
    const lead=ctx.agents.get(parent)
    if (lead && depth(lead)===0) return lead.model?.current()
  }
  ctx.on('llm/stream',async function* ({sessionId,signal,provider,model},next) {
    const agent=sessionId && ctx.agents.get(sessionId)
    if (!selected(agent)) return yield* next()
    let denial=!personal(agent) ? blockedProject : !await skillsAllowed(agent,signal) ? skillBoundaryError : null
    // Creation listeners alone cannot cover a reused live agent. Check the
    // resolved provider and model again before admitting an outgoing request.
    if (!denial && agent && depth(agent)>0) {
      const route=parentRoute(agent.session.header.parentSession)
      if (!route || route.provider!==provider || route.model!==model) denial=missingRoute
    }
    if (denial) {
      yield {type:'finish',reason:{kind:'error',failure:{code:'INVALID_REQUEST',message:denial}}}
      return
    }
    yield* next()
  },{prepend:true})
  const instructions = desktop ? persona('auto','workspace-write').replace(' powered by {{model}}','') : ''
  // Desktop attaches file tools to an inherited preset scope. Pin exactly
  // those definitions at agent creation. A later scoped replacement is denied.
  const inherited = new WeakMap()
  ctx.on('agent/created', ({ agent }) => {
    if (!selected(agent)) return
    if (!personal(agent,false)) throw new Error('个人调度不可操作公司工作区。')
    const level = depth(agent)
    if (level === 0) return
    if (level > 1) throw new Error('Only the lead can delegate.')
    if (agent.session.header.isSeeded) {
      throw new Error('A delegated session must start without parent history. Use subagent with a focused prompt.')
    }
    // A resumed child keeps its original provider, model and effort in the
    // SDK descriptor. Rebind before it can start a new request on that route.
    const parent=agent.session.header.parentSession
    if (parent) {
      const route=parentRoute(parent)
      if (!route) throw Error(missingRoute)
      const choice=agent.model.current()
      if (choice?.provider!==route.provider || choice.model!==route.model || choice.reasoningEffort!==route.reasoningEffort) {
        agent.model.select(route)
      }
    }
    const preset = desktop && agent.ctx.get('agentPresets')?.composedPreset(agent.ctx)
    const allowed = new Map()
    for (const tool of inspection) {
      const definition = ctx.tools.get(tool) ?? (preset === 'standard' || daily ? ctx.tools.get(tool, agent) : undefined)
      if (definition) allowed.set(tool, definition)
    }
    inherited.set(agent, allowed)
    agent.ctx.tools.restrict({ allow: [...allowed.keys()] })
    if (daily) agent.ctx.tools.setRoot(inspectionRegistry(allowed))
  })

  ctx.tools.guard(exec => {
    const { agent, name: tool } = exec
    if (!selected(agent)) return
    if (agent && !personal(agent)) return deny('PROJECT_CHANGED',blockedProject)
    if (agent && depth(agent) > 0) {
      const definition = inherited.get(agent)?.get(tool)
      if (!inspection.includes(tool) || !definition || ctx.tools.get(tool, agent) !== definition) {
        return deny('READ_ONLY_CHILD', 'Use read, read_image, glob or grep for evidence. Return findings to the lead for edits and tests. No further delegation.')
      }
      const path = tool === 'read' || tool === 'read_image'
        ? exec.arguments?.file_path : exec.arguments?.path ?? '.'
      if (!inWorkspace(ctx, agent, path)) {
        return deny('CHILD_PATH', 'Inspect an existing file or directory inside the original workspace. Ask the lead to check external files.')
      }
      return
    }
    if (blocked.has(tool) || tool.startsWith('subagent_')) {
      return deny('UNSUPPORTED_DISPATCH', 'Use only the configured subagent tool for fresh, read-only assignments, or complete the work directly.')
    }
    if (tool === 'subagent') {
      if (daily && agent && active(agent.id).length>=2) return deny('CHILD_LIMIT','Wait for one of the two investigators to finish.')
      if (!agent || !inWorkspace(ctx, agent, '.')) {
        return deny('CHILD_DIRECTORY', 'Return to the original workspace before delegating, or handle this work directly.')
      }
      return delegationError(exec.arguments)
    }
  })

  ctx.systemPrompt.context({
    name: standardGate?'dshx:standard-inspection':'orchestrator:inspection',
    order: ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION'),
    required: true,
    text: ({ agent }) => !selected(agent) ? '' : agent && depth(agent) > 0
      ? 'You are a read-only investigator. Inspect the assigned files inside the original workspace. For review, prioritize concrete regressions and describe the trigger. For exploration, trace the relevant call path. Report concise evidence with file and line references, uncertainty and a suggested check. The lead handles edits, commands and testing. Do not delegate. Your final answer is delivered automatically.'
      : instructions,
  })
}
