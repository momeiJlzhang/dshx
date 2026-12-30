window.__ModuleLoader__.load({id:'dshx-role-controls',factory:require=>{
  const React=require('react'),h=React.createElement
  const strict=(typeSymbol,parse)=>({mode:'strict',typeSymbol,create:()=>({parse})})
  const idCodec=strict('@deepseek-ai/dsh-session/types#SessionId',id=>{
    if (typeof id!=='string'||!id||id.length>256) throw Error('无效会话')
    return id
  })
  const modelCodec=strict('dshx-selection',value=>{
    if(!value || Object.keys(value).length!==4 || !['understand','plan','execute','review'].every(k=>typeof value[k]==='string')) throw Error('无效模型')
    return value
  })
  const name='dshx-role-controls',serviceKey='dshxRoles'
  const flag=x=>{if(typeof x!=='boolean')throw Error('无效开关');return x}
  const preferenceEdit=x=>{if(!x||typeof x!=='object')throw Error('无效设置');return x}
  const payloads={remember:['selection',modelCodec],
    savePreset:['preset',strict('dshx-preset',preferenceEdit)],toggle:['on',strict('dshx-flag',flag)],configure:['change',strict('dshx-change',preferenceEdit)]}
  const globalMethods=['settings','configure','refreshSources','savePreset']
  const contribution={package:name,descriptors:['read','reload','toggle','remember','inherit',...globalMethods].map(method=>{
    const global=globalMethods.includes(method),arg=payloads[method]
    return {id:name+'#dshxRoles/'+method,namespace:serviceKey,method,service:serviceKey,invocation:{kind:'direct'},
      ...(!global?{scope:{context:'agent',wire:'agentId'}}:{}),result:{mode:'src-json'},
      parameters:[...(!global?[{name:'agent',wire:'agentId',source:'lookup',lookup:'agent',codec:idCodec}]:[]),
        ...(arg?[{name:arg[0],wire:arg[0],source:'json',codec:arg[1]}]:[])]}
  })}

  const hint={understand:'只读检索、提炼问题',plan:'制定方法与步骤',execute:'修改文档和代码，复测',review:'执行后核对实际结果'}
  const keys=Object.keys(hint)
  function icon(kind) {
    const shape={bolt:'M13.5 2 4 14h7l-.5 8L20 10h-7Z',right:'m9 6 6 6-6 6',
      shield:'M12 2 4 5v6c0 5 3.6 8.5 8 11 4.4-2.5 8-6 8-11V5L12 2Z M8.5 11.5l2.5 2.5 4.5-5',
      refresh:'M20 11a8 8 0 1 0-2 6M20 4v7h-7',close:'M6 6l12 12M18 6 6 18',down:'m5 9 7 7 7-7'}[kind]
    return h('svg',{width:kind==='down'?13:16,height:kind==='down'?13:16,viewBox:'0 0 24 24',
      stroke:'currentColor',strokeWidth:1.8,fill:'none',strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:shape}))
  }
  const effortText={low:'低 · low',medium:'中 · medium',high:'高 · high',xhigh:'超高 · xhigh',max:'最高 · max',ultra:'ultra',none:'无 · none',off:'关闭'}
  const titleFor=(data,id)=>{
    const item=data.items[id]
    return item?(item.family==='sender'?'跟随发送框 · ':'')+data.modelLabels[id]+' · '+(item.followEffort?'深度跟随 · ':'')+(item?.effort??'模型固定'):data.loading?'读取中…':'当前选择不可用'
  }
  const external=(data,id)=>['codex-cli','agy'].includes(data.sources[id])
  const externalTasks={understand:'分析目标和约束',execute:'制定操作和复测步骤'}
  function inputScope(data,key,id) {
    if(data.publicRoles.includes(key))return data.publicNotice
    if(external(data,id))return data.publicNotice+'发送框的 DSH 模型负责'+(key==='understand'?'只读检索和提炼。':'实际修改和复测。')
    return key==='understand'?'只读检索本次任务的文件。':'按会话权限运行命令、读写文档和代码、测试并修复。'
  }
  function Scope({data,draft}) {
    const work=[]
    if(external(data,draft.understand))work.push('只读检索和提炼')
    if(external(data,draft.execute))work.push('实际操作和复测')
    const sender=data.items.sender
    const detail=!data.global&&sender?'（'+sender.name+' · '+sender.effort+'）':''
    return h('div',{className:'dx-scope'},icon('shield'),h('div',null,
      h('div',null,h('strong',null,'决策、验收及所有外部模型'),data.publicNotice),
      work.length?h('div',null,h('strong',null,'发送框的 DSH 模型'),detail+'负责'+work.join('、')+'。'):
        h('div',null,h('strong',null,'理解和执行'),'由所选 DSH 内置模型读取资料、修改和复测。')))
  }
  function field(data,key,id,disabled,select,scopeId) {
    const item=data.items[id],family=data.families[item?.family],name=data.roles[key]
    const options=new Set(data.options[key].map(k=>data.items[k].family))
    const known=item&&options.has(item.family)
    const depth=item?.effort
    const sources=['codex-cli','agy','dsh']
    const fixed=!known||!depth||family.options.length<2
    const switchModel=e=>{
      const next=data.families[e.target.value]
      // Keep an explicit depth across DSH models only if both support it.
      const pinned=next.source==='dsh' && item?.source==='dsh' &&
        !item.followEffort && next.options.find(k=>!data.items[k].followEffort&&data.items[k].effort===depth)
      select(pinned||next.initial)
    }
    const describe=scopeId+key
    const scope=inputScope(data,key,id)
    const limited=data.publicRoles.includes(key)||external(data,id)
    return h('div',{className:'dx-field',key},
      h('span',{className:'dx-caption'},
        h('b',null,name,h('span',{className:'dx-access'+(limited?' dx-public':'')},
          limited?(data.publicRoles.includes(key)?'通用问题与必要片段':'仅通用问题'):key==='execute'?'可修改':'只读')),
        h('small',null,limited&&externalTasks[key]||hint[key]),
        h('span',{hidden:true,id:describe},titleFor(data,id)+'。'+scope)),
      h('span',{className:'dx-select'},
        h('select',{'aria-label':name+'模型','aria-describedby':describe,
          title:(item?.model??'')+' · '+titleFor(data,id)+' · '+scope,
          value:known?family.key:'',disabled,
          onChange:switchModel},
          !known&&h('option',{value:'',disabled:true},data.loading?'正在读取模型…':'不可用，请重新选择'),
          options.has('sender')&&h('optgroup',{label:'跟随发送框'},
            h('option',{value:'sender'},data.global?'跟随发送框 · DSH 内置':'跟随 · '+data.modelLabels[data.families.sender.initial])),
          ...sources.map(source=>{
            const list=[...options].map(k=>data.families[k]).filter(f=>f.key!=='sender'&&f.source===source)
            return list.length?h('optgroup',{key:source,label:data.sourceNames[source]},
              ...list.map(f=>h('option',{key:f.key,value:f.key},data.modelLabels[f.initial]))):null
          })),icon('down')),
      h('span',{className:'dx-select dx-depth'},
        fixed?h('span',{className:'dx-fixed',title:name+'仅支持此思考深度','aria-label':name+'思考深度'},
          !known?'—':depth?effortText[depth]:'模型固定'):
        h('select',{'aria-label':name+'思考深度','aria-describedby':describe,
          title:name+'思考深度 · '+(item.followEffort?'跟随发送框 · ':'')+depth,value:id,disabled,onChange:e=>select(e.target.value)},
          ...family.options.map(k=>{
            const choice=data.items[k]
            return h('option',{key:k,value:k},choice.followEffort?(data.global?'跟随发送框':'跟随 · '+choice.effort):
              effortText[choice.effort]??choice.effort)
          })),!fixed&&icon('down')))
  }
  const sameChoices=(a,b)=>!!a&&!!b&&keys.every(k=>a[k]===b[k])
  const progress={waiting:'未调用',running:'调用中',done:'已返回',failed:'失败',cancelled:'已取消',skipped:'已跳过'}
  function Receipt({data}) {
    const {turn,status,calls,abstraction,question,snippets,dispatch,understand,plan,execute,review}=data.receipt
    const audit=calls.review?.audit
    const conclusion=({pass:'所核条件符合',fail:'发现问题',unknown:'证据不足'})[audit?.verdict]
    const label={automatic:'自动调度 · 通用问题与必要片段',internal:'仅 DSH 内置',blocked:'未发送'}[dispatch]
    const row=(title,call)=>h('div',{key:title},h('span',null,title),h('span',null,call?
      data.sourceNames[call.source]+' · '+call.model+' · '+(call.effort??'固定'):'—'),
      h('span',{className:call?.status==='failed'?'dx-error':''},progress[call?.status]??'未调用'))
    return h('details',{className:'dx-receipt'},
      h('summary',null,'第 '+turn+' 轮 · 调用记录　'+({running:'进行中',done:'已完成',failed:'未完成',cancelled:'已取消'}[status])+(conclusion?' · '+conclusion:'')),
      ...keys.flatMap(id=>{
        const call=calls[id]
        const result=[row(data.roles[id],call)]
        if(call?.local)result.push(row(id==='understand'?'资料读取':'实际执行',call.local))
        return result
      }),
      data.receipt.auxiliary&&h('p',null,'通用问题与结果摘选 · 理解模型 '+data.receipt.auxiliary),
      audit&&h('p',{className:audit.verdict==='fail'||!conclusion?'dx-error':''},
        '执行后验收 · '+({file:'交付文件',json:'结构化答复',text:'最终答复'}[audit.kind]??'交付物')+' · '+
        (conclusion?conclusion+'，已核对 '+audit.refs.length+' 个片段。结论只覆盖可见部分。':
        (audit.end?'未完成 · ':'进行中 · ')+({stale:'后续操作使原验收失效',capture:'取得交付物',select:'摘选依据',filter:'筛选材料',review:'独立复核',recheck:'确认交付未变化'}[audit.phase]??'等待结果'))),
      data.receipt.late?.length>0&&h('p',null,data.receipt.late.map(k=>data.roles[k]).join('、')+'建议在最终答复生成期间返回，仅在此展示，未触发重写。'),
      abstraction&&h('section',{className:'dx-brief'},
        h('strong',null,'本轮通用问题'),h('span',null,label??(question?'仅 DSH 内置':abstraction==='running'?'提炼中':'未生成')),
        question&&h('p',null,question),
        data.receipt.briefTrace?.length>0&&h('p',null,'生成记录　'+data.receipt.briefTrace.map(k=>({accepted:'已生成',schema:'格式或编号无效',hold:'材料不宜外发',permission:'权限变化',cancelled:'取消或超时',stream:'请求未完成'}[k]??'未生成')).join(' → ')),
        data.receipt.localChecks?.length>0&&h('details',null,h('summary',null,'本轮本地检查与验收引用'),
          ...data.receipt.localChecks.map(t=>h('pre',{key:t.id},'['+t.id+'] '+({jsonSyntax:'JSON 顶层结构',suite:'本地测试集',assertions:'本地断言命令'}[t.kind]??'检查')+' · '+(t.status==='ok'?'正常':'异常')+(t.bound?' · '+({fileDigest:'测试版本相同',sameJSON:'实测值一致',differentJSON:'实测值不一致'}[t.bound]??''):'')+(t.scope?.length?' · '+t.scope.join(' '):'')+(audit?.testRefs?.includes(t.id)?' · 已引用':'')))),
        snippets?.length>0&&h('div',{className:'dx-snippets'},h('strong',null,'必要材料片段 · 仅决策与验收可见'),
          ...snippets.map((text,i)=>h('pre',{key:i},'['+(i+1)+'] '+text+(audit?.inputRefs?.includes(i+1)?'　✓ 已引用':'')))),
        understand&&h('details',null,h('summary',null,'目标、约束与待核实项'),h('p',null,understand)),
        plan&&h('details',null,h('summary',null,'决策方案与执行顺序'),h('p',null,plan)),
        execute&&h('details',null,h('summary',null,'操作、修复与复测步骤'),h('p',null,execute)),
        review&&h('details',null,h('summary',null,'实际结果核对与局限'),h('p',null,review),
          ...((data.receipt.checked??[]).filter(item=>audit?.refs?.includes(item.id)).map(item=>h('pre',{key:item.id},'['+item.id+'] '+item.value))))))
  }
  function Panel({data,save,close,reload,inherit,savePreset}) {
    const dialog=React.useRef(null)
    const scopeId=React.useId()
    const [draft,choose]=React.useState(data.selection)
    const [pending,wait]=React.useState(false)
    const [failure,fail]=React.useState('')
    React.useLayoutEffect(()=>{
      const el=dialog.current
      el.showModal()
      return ()=>el.close()
    },[])
    const [reloading,setReloading]=React.useState(false)
    // Use fresh data when the panel opens. Once editing begins, keep the
    // observed revision so another window's changes cannot be overwritten.
    const [snapshot,setBook]=React.useState(null)
    const book=snapshot??data.presets
    const [slot,selectSlot]=React.useState(Object.keys(book.values).find(k=>sameChoices(book.values[k],data.selection)))
    const [naming,nameDraft]=React.useState(false)
    const [receipt,notify]=React.useState('')
    const busy=data.loading||reloading
    const saving=pending||data.busy||busy
    const missingSender=!data.items.sender&&['understand','execute'].some(k=>external(data,draft[k]))
    const invalid=missingSender||keys.some(k=>!data.options[k].includes(draft[k]))
    const dirty=slot&&!sameChoices(book.values[slot],draft)
    const resettable=slot&&!sameChoices(data.presetDefaults[slot],book.values[slot])
    const editDraft=(value,name=slot)=>{
      setBook(book);selectSlot(name);choose(value);nameDraft(false);notify('');fail('')
    }
    const persist=async name=>{
      if(saving||invalid||!name)return
      wait('preset');fail('');notify('')
      try {
        const result=await savePreset({name,revision:book.revision,selection:draft})
        if(!result?.ok||!sameChoices(result.value?.values?.[name],draft))throw Error()
        setBook(result.value);selectSlot(name);nameDraft(false)
        notify('已保存「'+name+'」预设。'+(data.global?'要设为默认，请点「保存默认分工」。':'要在当前会话使用，请点「保存并记住」。'))
        changed()
      }catch{fail('预设未保存。请检查模型来源，或重新打开面板获取最新预设。')}
      finally{wait(false)}
    }
    const presetBar=book.error?h('p',{className:'dx-error',role:'alert'},book.error):
      h('div',{className:'dx-presets',role:'group','aria-label':'模型分工预设'},
        h('span',{className:'dx-presets-label'},naming?'保存到':'预设'),
        h('div',{className:'dx-presets-list'+(naming?' dx-naming':'')},
          ...Object.entries(book.values).map(([name,choice])=>h('button',{
            key:name,type:'button',disabled:saving||!!(naming&&invalid),
            'aria-label':naming?'将当前分工保存至'+name+'预设':name+'预设',
            'aria-pressed':naming?undefined:slot===name,
            title:naming?'用当前四项分工覆盖「'+name+'」':keys.map(k=>data.roles[k]+' · '+titleFor(data,choice[k])).join('\n'),
            onClick:()=>naming?persist(name):editDraft(choice,name)
          },name))),
        h('div',{className:'dx-preset-actions'},
          !naming&&resettable&&h('button',{type:'button',disabled:saving,
            title:'载入「'+slot+'」的初始分工，保存预设后生效',onClick:()=>editDraft(data.presetDefaults[slot])},'恢复初始'),
          h('button',{type:'button',className:'dx-preset-save',disabled:saving||(!naming&&invalid),
            onClick:()=>{if(!naming&&dirty)return persist(slot);setBook(book);nameDraft(!naming);notify('');fail('')}},
            pending==='preset'?'正在保存…':naming?'取消保存':dirty?'保存「'+slot+'」':'保存为预设')))
    const sync=async()=>{
      if(saving)return
      setReloading(true);fail('')
      try {await reload()}catch{fail('读取失败，稍后可重新刷新。')}
      finally {setReloading(false)}
    }
    const commit=async(action='save')=>{
      if(saving||(invalid&&action!=='inherit'))return
      wait(action);fail('')
      try {
        const saved=await (action==='inherit'?inherit():save(draft))
        if (saved?.ok && saved.value && (action!=='save'||keys.every(k=>saved.value.selection[k]===draft[k]))) {
          close(saved.value)
          if(!data.global)changed()
          return
        }
        fail('设置已变化，请重新打开面板。')
      } catch { fail('暂时无法保存，请重试。') }
      wait(false)
    }
    const cancel=()=>{if(!pending)close()}
    const tip=data.global?'保存默认分工会清除上次记忆。已单独配置的会话保持原选择。每轮可能计费。':
      '从下一轮生效。下次开启调度或使用「DSHX 调度」预设时沿用这组分工，重启后也保留。每轮可能计费。'
    return h('dialog',{ref:dialog,className:'dshx-roles-dialog','aria-label':'模型分工',
      onCancel:e=>{e.preventDefault();cancel()},
      onClick:e=>{if(e.target===dialog.current)cancel()},onKeyDown:e=>e.stopPropagation()},
      h('div',{className:'dx-panel'},
        h('div',{className:'dx-head'},h('strong',null,'模型分工'),h('span',{className:'dx-badge'},data.global?'全局默认':'当前会话'),
          h('button',{type:'button',className:'dx-x','aria-label':'关闭模型分工',disabled:pending,onClick:cancel},icon('close'))),
        presetBar,
        h(Scope,{data,draft}),
        data.receipt&&h(Receipt,{data}),
        h('div',{className:'dx-catalog'},
          h('span',{role:'status'},busy?'正在读取本机模型和思考深度…':
            ['codex-cli','agy'].map(id=>{
              const status=data.statuses[id]
              return h('span',{key:id,className:status?.error?'dx-error':''},
                data.sourceNames[id]+' '+(status?.disabled?'已关闭':status?.error??((status?.count??0)+' 个模型')))
            })),
          h('button',{className:'dx-reload',type:'button',disabled:saving,onClick:sync,'aria-label':'刷新模型和思考深度'},icon('refresh'),busy?'读取中':'刷新')),
        h('div',{className:'dx-columns'},
          h('span',null,'角色与数据范围'),h('span',null,'模型与来源'),h('span',null,'思考深度')),
        h('div',{className:'dx-fields'},...keys.map(key=>field(data,key,draft[key],saving,
          value=>editDraft(old=>({...old,[key]:value})),scopeId))),
        h('p',{role:failure?'alert':'status',className:'dx-info'+(failure?' dx-error':'')},failure||(invalid&&!busy?
          (missingSender?'外部理解或执行需要发送框的 DSH 模型处理原始资料。请先选择可用的模型和深度。':
          !data.items.sender&&keys.some(k=>draft[k]==='sender'||draft[k].startsWith('sender/')||draft[k].endsWith('/sender'))?'发送框的模型或深度暂不可用，请选择发送框中可用的 DSH 模型，或手动指定各角色。':'所选模型或思考深度不可用，请刷新或重新选择。'):naming?'点击上方名称，用当前四项分工覆盖该预设。已生效的分工不变。':receipt||tip)),
        h('div',{className:'dx-actions'},
          h('button',{type:'button',disabled:saving,onClick:()=>editDraft(data.followSender,null),className:'dx-reset'},'全部跟随发送框'),
          data.overridden&&h('button',{type:'button',disabled:saving,title:'清除上次记忆，本会话改用全局默认分工',onClick:()=>commit('inherit')},'用全局默认'),
          h('button',{type:'button',disabled:!!pending,onClick:cancel},'取消'),
          h('button',{type:'button',disabled:saving||invalid,onClick:()=>commit(),className:'dx-apply'},
            pending==='save'?'正在保存…':data.global?'保存默认分工':'保存并记住'))))
  }
  const observers=new Set()
  const changed=()=>{for(const notify of observers)notify()}
  function Toggle({label,value,disabled,change}) {
    return h('button',{type:'button',className:'dx-toggle',role:'switch','aria-label':label,
      'aria-checked':!!value,disabled:!!disabled,onClick:e=>{e.stopPropagation();change(!value)}},h('span'))
  }
  function Settings({binding,view,compact}) {
    const [data,set]=React.useState(null)
    const [open,show]=React.useState(false)
    const [sources,expand]=React.useState(false)
    const [pending,wait]=React.useState(false)
    const [error,fail]=React.useState('')
    const seq=React.useRef(0)
    const read=async()=>{
      const n=++seq.current
      try{
        const result=await binding.settings()
        if(seq.current===n&&result?.ok){set(result.value);if(!result.value?.enabled)show(false)}
      }catch{if(seq.current===n)fail('读取调度设置失败')}
    }
    React.useEffect(()=>{
      read();observers.add(read)
      return ()=>{seq.current++;observers.delete(read)}
    },[])
    React.useEffect(()=>{
      if(!data?.loading)return
      const timer=setTimeout(read,550)
      return ()=>clearTimeout(timer)
    },[data])
    if(!data)return error?h('span',{role:'alert'},error):null
    if(view==='summary')return '在发送框切换调度，管理默认模型分工和来源。'
    const write=async(key,value)=>{
      if(pending)return
      wait(true);fail('')
      try{
        const result=await binding.configure({key,value,revision:data.revision})
        if(!result?.ok||!result.value)throw Error()
        seq.current++;set(result.value);changed()
        return result
      }catch{fail('未保存，请刷新后重试。');read()}
      finally{wait(false)}
    }
    const reload=async()=>{
      const result=await binding.refreshSources()
      if(!result?.ok||!result.value)throw Error()
      seq.current++;set(result.value);changed()
    }
    const master=h(Toggle,{label:'DSHX 智能调度',value:data.enabled,disabled:pending,change:v=>write('enabled',v)})
    if(compact)return master
    const row=(label,description,action)=>h('div',{className:'dx-settings-row'},
      h('div',null,h('strong',null,label),description&&h('div',{className:'dx-description'},description)),action)
    const disabled=pending||!data.enabled
    const action=(label,cb,extra={})=>h('button',{type:'button',className:'dx-manage',disabled,onClick:cb,...extra},label,icon('right'))
    return h('div',{className:'dx-settings'},
      view!=='page'&&row('DSHX 智能调度','在标准会话的发送框中显示「调度外部模型」开关。关闭后，已开始的任务仍按原设置完成。',master),
      row('默认启用调度','用于新建的标准会话，当前会话可单独切换。',
        h(Toggle,{label:'默认启用调度',disabled,value:data.defaultOn,change:v=>write('defaultOn',v)})),
      row('模型分工',keys.every(k=>data.selection[k]==='sender')?'四个角色均跟随发送框':'已自定义默认分工，开启调度后生效',
        action('配置',()=>{read();show(true)},{'aria-label':'配置默认模型分工'})),
      row('模型来源',['dsh','codex-cli','agy'].filter(id=>id==='dsh'||data.allowed[id]).map(id=>data.sourceNames[id]).join('、'),
        action('管理',()=>expand(!sources),{'aria-label':'管理模型来源','aria-expanded':sources})),
      sources&&data.enabled&&h('div',{className:'dx-source-list'},
        row('DSH 内置','四个角色均可选择，也可跟随发送框。',h('span',{className:'dx-description'},'始终启用')),
        ...['codex-cli','agy'].map(id=>{
          const status=data.statuses[id]
          const desc=!data.allowed[id]?'已停止读取此来源':data.loading?'读取中…':status?.error??((status?.count??0)+' 个模型。四个角色均可选。只接收通用问题或必要片段，验收可见筛选后的结果与实测摘要，原始资料和工具由 DSH 处理。')
          return h(React.Fragment,{key:id},row(data.sourceNames[id],desc,h(Toggle,{label:'启用 '+data.sourceNames[id],
            value:data.allowed[id],disabled:pending,change:v=>write('sources',{...data.allowed,[id]:v})})))
        }),
        h('button',{type:'button',className:'dx-manage',disabled:pending||data.loading,onClick:()=>reload().catch(()=>fail('刷新失败'))},
          icon('refresh'),'刷新模型和思考深度')),
      error&&h('div',{role:'alert'},error),
      open&&h(Panel,{data,savePreset:binding.savePreset,close:()=>show(false),reload,save:value=>write('selection',value)}))
  }
  function Control({binding}) {
    const [state,setState]=React.useState(null)
    const [open,toggle]=React.useState(false)
    const [switching,wait]=React.useState(false)
    const [problem,report]=React.useState('')
    const sequence=React.useRef(0)
    const button=React.useRef(null)
    const refresh=async()=>{
      const serial=++sequence.current
      try {
        const result=await binding.read()
        if(serial!==sequence.current)return
        const next=result.ok?result.value:null
        setState(next)
        if (!next?.on) toggle(false)
      } catch { if(serial===sequence.current)setState(null) }
    }
    React.useEffect(()=>{
      refresh()
      const dispose=binding.subscribe(refresh)
      return ()=>{sequence.current++;dispose()}
    },[binding.id])
    React.useEffect(()=>{
      if(!state?.loading&&!(open&&state?.busy))return
      const timer=setTimeout(refresh,state?.loading?450:1200)
      return ()=>clearTimeout(timer)
    },[state,open])
    const reload=async()=>{
      const result=await binding.reload()
      if(!result?.ok||!result.value)throw Error('刷新失败')
      sequence.current++
      setState(result.value)
    }
    if (!state) return null
    const choices=!state.on?state.nextSelection??state.selection:state.selection
    const detail=keys.map(k=>state.roles[k]+' · '+titleFor(state,choices[k])).join('，')+
      '。决策、验收及所有外部模型'+state.publicNotice
    const close=saved=>{
      if(saved){sequence.current++;setState(saved)}
      toggle(false)
      button.current?.focus({preventScroll:true})
    }
    const change=async()=>{
      if(switching||state.busy)return
      wait(true);report('')
      try{
        const result=await binding.toggle(!state.on)
        if(!result?.ok||result.value?.on!==!state.on)throw Error()
        sequence.current++;setState(result.value)
        if(!result.value.on)toggle(false)
      } catch {report('暂时无法切换，请等待当前任务结束。');refresh()}
      finally {wait(false)}
    }
    const menu={type:'button',ref:button,'aria-label':'模型分工，'+detail,
      'aria-haspopup':'dialog','aria-expanded':open,title:detail,onClick:()=>{refresh();toggle(true)}}
    return h(React.Fragment,null,
      h('span',{className:'dx-sender'+(state.on?' dx-on':'')},
        h('button',{type:'button',className:'dx-power',role:'switch','aria-checked':state.on,'aria-label':'调度外部模型 '+(state.on?'ON':'OFF'),
          title:problem||(state.busy?'当前任务结束后可切换':state.on?'关闭本会话的外部模型调度':'开启本会话的外部模型调度。'+detail),
          disabled:switching||state.busy,onClick:change},icon('bolt'),h('span',null,'调度外部模型'),h('b',null,state.on?'ON':'OFF')),
        state.on&&h('button',{...menu,className:'dx-arrow'},icon('down')),
        problem&&h('span',{className:'dx-problem',role:'alert'},problem)),
      open?h(Panel,{data:state,savePreset:binding.savePreset,save:binding.remember,inherit:binding.inherit,close,reload}):null)
  }
  function Seat({binding}) { return h(Control,{binding,key:binding.id}) }
  async function apply(ctx) {
    await ctx.remote.$mount(contribution)
    ctx.inject(['remote.dshxRoles','modelDirectories'],scope=>{
      const savePreset=edit=>scope.remote.dshxRoles.savePreset(edit)
      const registerSettings=()=>{
        const inject=()=>({binding:{savePreset,settings:()=>scope.remote.dshxRoles.settings(),
          configure:edit=>scope.remote.dshxRoles.configure(edit),refreshSources:()=>scope.remote.dshxRoles.refreshSources()}})
        scope.slots.inject('settings.section',()=>scope.slots.register({
          name:'settings.section',id:'dshx-plugins',order:22,label:()=>'插件',inject},Settings))
        scope.slots.inject('plugins.item',()=>scope.slots.register({
          name:'plugins.item',id:'dshx-scheduler',order:8,label:()=>'DSHX 智能调度',inject},Settings))
        scope.slots.inject('plugins.item.control',()=>scope.slots.register({
          name:'plugins.item.control',key:'dshx-scheduler',inject:()=>({...inject(),compact:true})},Settings))
      }
      if(scope.remote.dshxRoles?.settings){
        scope.remote.dshxRoles.settings().then(result=>{
          if(result?.ok&&result.value?.global)registerSettings()
        }).catch(()=>{})
      }
      scope.slots.inject('conversation.input.left',()=>scope.slots.register({
        name:'conversation.input.left',id:'dshx-role-picker',order:10,
        inject:id=>({binding:{
          id,savePreset,
          read:()=>scope.remote.dshxRoles.read(id),
          reload:()=>scope.remote.dshxRoles.reload(id),
          remember:selection=>scope.remote.dshxRoles.remember(id,selection),
          inherit:()=>scope.remote.dshxRoles.inherit(id),
          toggle:value=>scope.remote.dshxRoles.toggle(id,value),
          subscribe:refresh=>{
            const list=scope.sessions.list
            let last=list.getSnapshot().byId[id],timer
            const schedule=()=>{clearTimeout(timer);timer=setTimeout(refresh,140)}
            observers.add(schedule)
            const stop=list.subscribe(()=>{
              const row=list.getSnapshot().byId[id]
              if (last!==row){ last=row;schedule() }
            })
            const stopModel=scope.modelDirectories.directoryFor(id).store.subscribe(schedule)
            const off=scope.remote.$on('agent-preset/selected',sessionId=>{if(sessionId===id)schedule()})
            window.addEventListener('focus',schedule)
            return ()=>{observers.delete(schedule);stopModel();stop();off();clearTimeout(timer);window.removeEventListener('focus',schedule)}
          }
        }})
      },Seat))
    })
  }
  return Object.defineProperty({apply,inject:['sessions','slots','remote']},Symbol.toStringTag,{value:'Module'})
},meta:()=>({stylesheets:{'dshx-role-controls.css':{text:()=>`
.dx-sender{display:inline-flex;align-items:center;position:relative;flex:none;border-radius:8px;white-space:nowrap;color:var(--dsw-alias-label-secondary,#626673)}
.dx-sender.dx-on{color:light-dark(#3158d8,#a6bcff);background:#5172fa17}
.dx-sender button,.dx-settings .dx-manage{display:inline-flex;align-items:center;justify-content:center;gap:4px;cursor:pointer;outline-offset:2px;box-sizing:border-box;height:28px;padding:0 7px;color:inherit;border:0;background:transparent;border-radius:7px;font:13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif}
.dx-sender button:disabled,.dx-settings button:disabled,.dx-toggle:disabled{opacity:.55;cursor:default}
.dx-sender button:not(:disabled):hover,.dx-settings .dx-manage:not(:disabled):hover{background:#8080801a}
.dx-sender .dx-arrow{padding:0 6px;width:24px}
.dx-sender .dx-power b{font-size:11px;font-weight:600}
.dx-sender .dx-power svg{width:15px;height:15px}
.dx-on .dx-power svg{fill:currentColor}
.dx-sender .dx-problem{position:absolute;bottom:32px;padding:5px 9px;border-radius:8px;background:Canvas;color:CanvasText;font-size:12px;box-shadow:0 2px 16px #0002}
.dx-settings{max-width:755px;margin:0 auto;color:var(--dsw-alias-label-primary,CanvasText);font:14px/1.55 -apple-system,BlinkMacSystemFont,sans-serif}
.dx-settings-row{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:16px 2px;border-bottom:1px solid #8883}
.dx-settings-row strong{font-weight:500}
.dx-settings .dx-description{font-size:12px;color:var(--dsw-alias-label-secondary,#747986);margin-top:3px}
.dx-settings .dx-manage{flex:none;color:light-dark(#3559ce,#a6bcff)}
.dx-settings .dx-source-list{padding:0 15px 12px;background:#8881;border-radius:12px;margin:10px 0}
.dx-source-list>.dx-manage{margin-top:10px}
button.dx-toggle{position:relative;flex:none;box-sizing:border-box;cursor:pointer;width:37px;height:21px;border-radius:15px;background:#8886;border:0;padding:0}
button.dx-toggle[aria-checked=true]{background:light-dark(#16191f,#537bff)}
button.dx-toggle span{position:absolute;top:2px;left:2px;width:17px;height:17px;background:white;border-radius:50%;transition:transform .14s}
button.dx-toggle[aria-checked=true] span{transform:translateX(16px)}
@media(prefers-reduced-motion:reduce){button.dx-toggle span{transition:none}}
@container(max-width:395px){.dx-sender .dx-power span{display:none}}
.dshx-roles-dialog button,.dshx-roles-dialog select{
  font:inherit;color:inherit;background:transparent;border:0;cursor:pointer;outline-offset:2px;box-sizing:border-box;
}
.dshx-roles-dialog button:hover{background:var(--dsw-alias-interactive-bg-hover,#8882)}
.dshx-roles-dialog{padding:0;margin:auto;border:1px solid #8080802b;border-radius:18px;overflow:auto;
  width:min(667px,calc(100vw - 32px));max-height:calc(100dvh - 40px);box-shadow:0 18px 66px #10192b26,0 2px 8px #10192b0a;
  color:var(--dsw-alias-label-primary,CanvasText);background:var(--dsw-alias-bg-primary,Canvas);font:13px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;text-align:left}
.dshx-roles-dialog::backdrop{background:rgba(30,36,46,.23)}
@scope (.dshx-roles-dialog) {
.dx-panel{padding:20px 22px}
.dx-head,.dx-actions{display:flex;align-items:center;gap:10px}
.dx-head strong{font-size:18px;font-weight:600}
.dx-badge{font-size:11px;background:#5073fa18;color:var(--dsw-alias-label-secondary,#505d7c);border-radius:6px;padding:2px 7px}
.dx-head .dx-x{margin-left:auto;display:grid;place-items:center;width:28px;height:28px;border-radius:7px}
.dx-presets,.dx-presets-list,.dx-preset-actions{display:flex;align-items:center}
.dx-presets{flex-wrap:wrap;gap:6px 10px;margin-top:13px}
.dx-presets-label,.dx-preset-actions{color:var(--dsw-alias-label-secondary,#626673);font-size:12px}
.dx-presets-list{gap:2px;border-radius:9px;padding:3px;background:#858c9d19}
.dx-presets button{font-size:13px;line-height:20px;padding:4px 15px;border-radius:7px;white-space:nowrap}
.dx-presets button:hover:not(:disabled){background:#8797be1a}
.dx-presets-list button[aria-pressed=true]{background:var(--dsw-alias-bg-primary,Canvas);box-shadow:0 1px 4px #0c1b3a24;font-weight:600}
.dx-preset-actions{margin-left:auto;gap:4px}
.dx-preset-actions button{font-size:12px;padding:5px 7px}
.dx-preset-save,.dx-naming button,.dx-presets-list button[aria-pressed=true]{color:light-dark(#325acb,#96b3ff)}
.dx-naming{background:#4169ed16}
.dx-panel .dx-info,.dx-caption small{font-size:12px;color:var(--dsw-alias-label-secondary,#626673);line-height:1.6}
.dx-panel{--dx-public:light-dark(#146653,#8fe5ce);--dx-tint:light-dark(#eaf7f3,#174139)}
.dx-scope{display:flex;align-items:flex-start;gap:8px;background:var(--dx-tint);color:var(--dx-public);
  border-radius:10px;padding:10px 12px;margin:12px 0 5px;font-size:12px;line-height:1.6}
.dx-scope svg{flex:none;margin-top:2px}
.dx-scope strong{font-weight:600}
.dx-receipt{font-size:12px;margin:9px 0 4px;color:var(--dsw-alias-label-secondary,#626673)}
.dx-receipt summary{cursor:pointer;font-weight:500;padding:3px 0}
.dx-receipt>div{display:grid;grid-template-columns:58px minmax(0,1fr) auto;gap:8px;margin-top:4px;overflow-wrap:anywhere}
.dx-brief{margin:9px 0;padding:10px 12px;background:#858c9d10;border-radius:9px;line-height:1.6}
.dx-brief strong{font-weight:600;margin-right:9px;color:var(--dsw-alias-label-primary,CanvasText)}
.dx-brief p{margin:5px 0;white-space:pre-wrap;overflow-wrap:anywhere}
.dx-snippets{margin-top:8px}
.dx-snippets pre{margin:5px 0;padding:8px 10px;max-height:260px;overflow:auto;border-radius:6px;background:#858c9d18;
  white-space:pre-wrap;overflow-wrap:anywhere;font:11px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace}
.dx-brief summary{color:light-dark(#325acb,#96b3ff)}
.dx-catalog,.dx-catalog>span,.dx-reload{display:flex;align-items:center;gap:12px}
.dx-catalog{justify-content:space-between;color:var(--dsw-alias-label-secondary,#626673);font-size:12px;margin:6px 0 10px}
.dx-catalog>span{flex-wrap:wrap;gap:4px 16px}
.dx-catalog .dx-reload{gap:4px;flex:none;padding:4px 7px;border-radius:6px;color:light-dark(#325acb,#96b3ff)}
.dx-reload svg{width:14px;height:14px}
.dx-field,.dx-columns{display:grid;grid-template-columns:165px minmax(0,1fr) 127px;align-items:center;gap:10px}
.dx-columns{font-size:12px;color:var(--dsw-alias-label-secondary,#626673);margin:4px 0 1px}
.dx-field{border-top:1px solid #878b961f;min-height:62px}
.dx-fixed{display:block;padding-left:11px;font-size:13px;color:var(--dsw-alias-label-secondary,#626673)}
.dx-field:first-child{border-top:0}
.dx-caption small{display:block}
.dx-caption b{display:flex;align-items:center;gap:7px;font-size:14px;font-weight:500}
.dx-access{border-radius:5px;padding:1px 5px;font-size:11px;line-height:16px;background:#858c9d18;color:var(--dsw-alias-label-secondary,#626673)}
.dx-access.dx-public{background:var(--dx-tint);color:var(--dx-public)}
.dx-select{position:relative;min-width:0}
.dx-select select{appearance:none;min-width:0;border-radius:9px;width:100%;height:35px;font-size:13px;line-height:20px;padding:0 27px 0 10px;
  background:#88888809;border:1px solid #898e993f;text-overflow:ellipsis}
.dx-select select:hover{border-color:#748af2}
.dx-select svg{pointer-events:none;position:absolute;top:11px;right:10px}
.dx-panel .dx-info{margin:4px 0 17px;background:#858c9d10;border-radius:9px;padding:9px 11px}
.dx-panel .dx-error{color:#cb4242}
.dx-actions{justify-content:flex-end;flex-wrap:wrap;gap:8px}
.dx-actions button{font-size:13px;font-weight:500;padding:7px 14px;line-height:20px;border-radius:9px}
.dx-actions .dx-reset{margin-right:auto;padding:7px 8px;color:var(--dsw-alias-label-secondary,#646779)}
.dx-actions .dx-apply{background:#4169ed;color:#fff}
.dx-actions .dx-apply:hover{background:#335bd9}
.dx-panel :disabled{opacity:.55;cursor:default}
@media(max-width:629px){
  .dx-panel{padding:15px}
  .dx-field,.dx-columns{grid-template-columns:minmax(0,1fr) 124px;gap:7px}
  .dx-columns>span:first-child{display:none}
  .dx-actions{gap:4px}
  .dx-actions button{padding:7px 8px}
  .dx-field{padding:9px 0}
  .dx-caption{grid-column:1/-1;display:flex;align-items:baseline;gap:8px}
  .dx-caption small{font-size:11px}
  .dx-select select{font-size:12px;padding-left:6px}
}
}
`}}})})
