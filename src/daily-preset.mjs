import { dirname,join } from 'node:path'

// Retain the preset for existing sessions. The controls plugin adds an
// independent, opt-in switch in standard conversations.
const builtin=(id,config,name=id)=>({id,name:'@deepseek-ai/dsh-'+name,...(config && {config})})
const group=(id,isolate,config)=>({id,name:'cordis:group',group:true,isolate,config})
export const presetKey='preset-dshx'
export const controlsKey='dshx-role-controls'
export const presetLabel='DSHX 调度'
// Exact descriptions from old releases let the installer recognize an
// unmodified registration and preserve any user-customized preset.
export const previousDescription='简单任务直接处理，复杂任务最多两位只读助手并行调查，主控修改和验收。沿用当前模型与权限。'
export const fixedDescription='按发送框的四角色分工运行。理解和执行使用 DSH，决策与验收模型只处理固定公开题。沿用当前会话权限。'
export const previewDescription='DSH 先理解任务并提炼通用问题，顾问给出方案和验收方法，再由 DSH 执行。外部模型仅接收本轮确认的通用问题。'
export function dailyPreset(plugin) {
  return {insert:[builtin(presetKey,{
    id:'dshx',name:presetLabel,order:5,
    description:'DSH 先理解任务并提炼通用问题，自动交给顾问制定方案和验收方法，再由 DSH 执行。顾问不接收原始文档和代码。',
    plugins:[
      builtin('persona',{prefix:'You are a coding agent powered by {{model}}.'}),
      builtin('agent-instructions',{maxBytes:65536}),builtin('time-context'),
      builtin('tool-bash'),builtin('tool-fs'),builtin('tool-fs-search',{sampleOverCapGlobResults:false}),
      builtin('tool-jobs'),builtin('skill-filesystem'),builtin('tool-skill'),builtin('command-goal'),builtin('tool-goal'),
      group('planning',{planMode:true},[builtin('plan-mode',{
        section:'While plan mode is active, investigate without modifying files or running mutating commands. Ask about unresolved decisions. Submit a complete plan using exit_plan_mode and wait for approval before implementing it.'
      })]),
      group('compaction',{compaction:true,toolResultPruner:true},[
        builtin('compaction-basic'),builtin('command-compact'),
        builtin('tool-result-pruner',{thresholdChars:8192,headChars:4096,tailChars:1024},'compaction-tool-result-pruner')
      ]),
      builtin('tool-subagent-control',{interrupt:false}),
      builtin('tool-subagent',{provider:'spawn',toolName:'subagent',modelSelection:false,modelDiscovery:false}),
      builtin('tool-ask-user'),builtin('tool-todo',{allowParallelInProgress:true}),
      builtin('tool-web',{fetch:true,searchTimeoutMs:60000}),builtin('present',undefined,'tool-present'),builtin('tool-document'),
      {id:'dshx-orchestrator',name:plugin,config:{desktop:true,daily:true}}
    ]
  },'agent-preset'),{id:controlsKey,name:join(dirname(plugin),'role-controls/host.mjs'),config:{daily:true}}]}
}
