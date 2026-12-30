import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { persona } from '../../src/strategy.mjs'
import { assertPersonalWorkspace } from '../../src/project-boundary.mjs'
import { installation } from '../../src/runtime.mjs'

const root=fileURLToPath(new URL('../..',import.meta.url))

// SDK fixture for replay and loopback tests. Never register desktop accounts.
export function launch({cwd,dir,home,mode,sandbox,patch}) {
  assertPersonalWorkspace(cwd)
  const {node,bin}=installation()
  const solo=mode==='solo'
  const deny=['schedule','tool-schedule','llm-pi-ai','tool-plugin-manager','tool-workflow','workflow-ptc',
    'tool-subagent-fork','subagent-fork-in-process','tool-agent-team']
  const rows=[
    ...deny.map(id=>({id,disabled:true})),
    {id:'session-log-deepseek',config:{enabled:false}},
    {id:'permission',config:{presets:{
      'workspace-write':{sandbox:'workspace-write',approval:'ask'},
      'read-only':{sandbox:'read-only',approval:'ask'}
    }}},
    {id:'system-prompt',config:{personaPrefix:persona(mode,sandbox)}},
    {id:'subagent',config:{maxDepth:solo?0:1,maxActiveSubagents:2}},
    {id:'tool-subagent',disabled:solo,config:{provider:'spawn',toolName:'subagent',maxDepth:1}},
    {id:'tool-subagent-control',disabled:solo,config:{interrupt:true}},
    {id:'skill-filesystem',config:{watch:false,customSkillDirs:[]}},
    {insert:[{id:'dshx-orchestrator',name:join(root,'plugin/orchestrator.mjs')}]}
  ]
  const data=JSON.stringify(rows)
  const digest=createHash('sha256').update(data).digest('hex')
  const overlay=join(dir,digest+'.patch.yml')
  mkdirSync(home,{recursive:true,mode:0o700})
  if(!existsSync(overlay))writeFileSync(overlay,data,{flag:'wx',mode:0o600})
  else if(readFileSync(overlay,'utf8')!==data)throw Error('临时 SDK 配置已变化')
  const env={...process.env,DSH_HOME:home,DSH_TELEMETRY_DISABLED:'1',
    DSH_PERMISSION_MODE:sandbox,DSH_PRIMARY_RUNTIME:'',DSH_MAX_TOKENS_AS_SUCCESS:'false'}
  return {node,args:[bin,'--profile','sdk','--patch',overlay,'--patch',patch],env}
}
