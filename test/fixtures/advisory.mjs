import { compileBrief,advisoryPrompt } from '../../src/daily-public.mjs'

export const stale={task:'修复问题',subject:'异步请求',when:'切换上下文',issue:'旧结果覆盖新状态',
  needs:['只保留最新结果','避免并发冲突'],limits:['不能依赖返回顺序'],priority:'正确性'}
export const copy={task:'验证行为',subject:'文件处理',when:'局部修改',issue:'可能产生副作用',
  needs:['避免覆盖原件','保持内容完整'],limits:['保留已有数据'],priority:'可验证性'}
export const snippets=[
  '排查记录同时出现已经处理和仍待验证，摘录若只保留前一项会把状态写成已解决。',
  '只调整措辞时，原结论、数字、前提和例外都不能变。'
]
export const answers={
  understand:JSON.stringify({goal:'只保留当前请求的结果。',constraints:['不能假设结果顺序。'],unknowns:['请求能否取消。']}),
  execute:JSON.stringify({actions:['记录发起时的代次。','写入前比对代次。'],verify:'逆序返回后检查展示。',repair:'修复遗漏的入口再复测。'}),
  plan:JSON.stringify({decision:'先确定有效代次。',tradeoff:'取消操作只能减少开销，仍须核对代次。',
    steps:['在上下文切换时更新代次。','只接纳匹配当前代次的结果。'],branches:['若支持取消，可提前停止旧请求。']}),
  review:JSON.stringify({checks:['先发后到的旧结果不应覆盖最新结果。','重复返回不应产生重复展示。'],
    counterexample:'相同条件连续发起两次请求。',stop:'若旧响应仍然改变展示，应停止交付。'})
}
export const copyAnswers={
  plan:JSON.stringify({decision:'建立独立副本。',tradeoff:'额外占用少量空间以保留原件。',
    steps:['只读获取原件内容。','新建副本并对比两份内容。'],branches:['若目标已存在，应停止覆盖。']}),
  review:JSON.stringify({checks:['原件仍保持不变。','副本和原件内容完全一致。'],counterexample:'目标名称已被使用。',stop:'原件发生变化时停止。'})
}
export function identify(prompt,concepts=[stale,copy]){
  if(prompt?.startsWith('DSHX 本轮问题抽象。'))return 'abstract'
  for(const concept of concepts){
    const brief=compileBrief(JSON.stringify(concept))
    for(const role of Object.keys(answers))if(prompt===advisoryPrompt(role,brief))return role
  }
}
