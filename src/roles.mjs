import { classic,externalKey,builtinKey,sourceNames } from './model-catalog.mjs'
export { sourceNames }
export const roles=Object.freeze({understand:'理解',plan:'决策',execute:'执行',review:'验收'})
// These roles always see only the brief and validated excerpts. Workspace
// retrieval and writing stay on the execution route, with a separate native
// route for private work.
export const publicRoles=Object.freeze(['plan','review'])
export const workspaceRoles=Object.freeze(['understand','execute'])
export const publicNotice='自动接收本轮通用问题；决策与验收另可收到执行模型筛选后的连续代码或文档区段，验收在执行结束后获得结果片段与本地检查摘要（不可信数据），不能直接访问原始文件、会话、工具或测试环境。'
export const followSender=Object.freeze(Object.fromEntries(Object.keys(roles).map(role=>[role,'sender'])))
const uniform=key=>Object.freeze(Object.fromEntries(Object.keys(roles).map(role=>[role,key])))
export const presetDefaults=Object.freeze({
  快速:uniform('flash/low'),
  均衡:Object.freeze({understand:'flash/high',plan:'pro/high',execute:'flash/high',review:'pro/high'}),
  深度:uniform('pro/max')
})
export function transportRoles(input) {
  if (!input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).length!==4 ||
      !Object.keys(roles).every(role=>Object.hasOwn(input,role) && typeof input[role]==='string' &&
        (input[role]==='sender' || builtinKey(input[role]) || Object.hasOwn(classic.items,input[role]) || externalKey(input[role])))) throw Error('模型组合无效')
  return Object.freeze(Object.fromEntries(Object.keys(roles).map(key=>[key,input[key]])))
}
export function checkedRoles(input,catalog=classic) {
  const selection=transportRoles(input)
  for(const key of Object.keys(roles)){
    const id=selection[key]
    if(!catalog.items[id]||!catalog.options[key].includes(id))throw Error('所选模型或深度不可用，请刷新后重新选择')
  }
  return selection
}

// Resolve only after validating the selections against this turn's catalog.
// No default substitution when the Sender cannot handle private material.
export function workspaceRoutes(items,sender) {
  return Object.fromEntries(workspaceRoles.map(role=>{
    const local=items[role].source==='dsh'?items[role]:sender
    if(local?.source!=='dsh'||!local.provider)
      throw Error('外部理解或执行需要发送框的 DSH 模型处理原始资料。请先选择可用的模型和深度。')
    return [role,local]
  }))
}
