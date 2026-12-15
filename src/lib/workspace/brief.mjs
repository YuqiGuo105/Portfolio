const repo='https://github.com/YuqiGuo105/Portfolio/blob/main/'
const projectSource=repo+'scripts/portfolio-platform-project.json'
const labSource=repo+'docs/architecture/platform-interactive-lab.json'
const stop=new Set('about across also and are can does find for from how into its project research service services show that the this what when where which with you yuqi portfolio'.split(' '))
const concepts=[
  [/\b(retr(y|ies|ied)|backoff)\b|重试/gi,'retry'],
  [/\b(duplicate\w*|dedup\w*|idempoten\w*|redeliver\w*)\b|重复|去重|幂等/gi,'dedup'],
  [/卡夫卡/gi,'kafka'], [/通知/g,'notification'], [/搜索/g,'search'], [/访客/g,'visitor'], [/缓存/g,'cache'],
  [/故障|恢复/g,'recovery'], [/工具/g,'tool'], [/邮件/g,'email'], [/监控/g,'monitoring'],
]

function tokens(value){
  for(const [pattern,word] of concepts)value=value.replace(pattern,' '+word+' ')
  return new Set((value.toLowerCase().match(/[a-z0-9]{3,}/g)||[]).filter(t=>!stop.has(t)))
}

function projectNotes(html){
  const rows=[]
  let label
  const template=document.createElement('template')
  template.innerHTML=html
  for(const element of template.content.querySelectorAll('h3,p,li')){
    const text=element.textContent.replace(/\s+/g,' ').trim()
    if(element.matches('h3'))label=text.replace(/^\d+\.\s*/,'').split(' — ')[0]
    else if(label && text.length>=40){
      const detail=text.length>410?text.slice(0,407)+'...':text
      rows.push({label,detail,service:'Project notes',url:projectSource})
    }
  }
  return rows
}

function architectureNotes(metadata,scenarios){
  // Match consumers to actual incoming edges, not just components named "Kafka".
  const edges=scenarios.flatMap(flow=>flow.steps)
  const topics=new Set(edges.filter(edge=>edge.operation==='kafka').map(edge=>edge.nodeId))
  const inputs=new Map(edges.filter(edge=>topics.has(edge.from)).map(edge=>[edge.to,edge.from]))
  return Object.entries(metadata).map(([id,info])=>({
    label:id.split('-').map(w=>w[0].toUpperCase()+w.slice(1)).join(' '),
    detail:(inputs.has(id)?'Kafka · '+inputs.get(id)+' → '+id+'. ':'')+info.responsibility+' '+info.reliability.join(' · '),
    service:'Architecture',url:labSource,
  }))
}

// Score only the bundled public text. Drafts and job descriptions stay in memory.
function retrieve(goal,rows){
  const query=tokens(goal)
  const score=text=>{
    const matches=[...tokens(text)].filter(t=>query.has(t))
    return matches.reduce((sum,t)=>sum+1+
      (/^(?:kafka|java|valkey|postgresql|opensearch|redis|mcp|rag|pgvector)$/.test(t)?1:0)+
      (text.toLowerCase().includes(t)?0.25:0),0)
  }
  const ranked=rows.map(row=>({row,score:score(row.detail)*3+score(row.label)}))
    .filter(x=>x.score>0).sort((a,b)=>b.score-a.score).slice(0,2)
  return ranked.map(item=>item.row)
}

export async function researchBrief(goal,project,metadata,scenarios,call){
  const notes=await call('search_project_notes',()=>retrieve(goal,projectNotes(project.content)))
  const lab=await call('search_architecture',()=>retrieve(goal,architectureNotes(metadata,scenarios)))
  // One extra lookup, only for a missing source. Use the documented
  // component name, not the full text of a possibly unrelated passage.
  if(!notes.length && lab.length){
    notes.push(...await call('search_project_notes',()=>retrieve(lab[0].label,projectNotes(project.content))))
  }else if(!lab.length && notes.length){
    lab.push(...await call('search_architecture',()=>retrieve(notes[0].label,architectureNotes(metadata,scenarios))))
  }
  const rows=[...notes,...lab]
  if(!rows.length)throw Error('No local evidence matched. Try a more specific technology or topic.')
  const missing=[]
  if(!notes.length)missing.push('Project notes')
  if(!lab.length)missing.push('Architecture')
  return {key:'brief',title:'Research brief',source:rows[0].url,rows,missing,
    summary:rows.length+' passages from '+(2-missing.length)+' portfolio document'+(missing.length?'':'s')+'.',
    planner:'Two public sources',researchers:[
      {agent:'Project researcher',message:'Project text search · '+notes.length+' passages'},
      {agent:'Architecture researcher',message:'Architecture search · '+lab.length+' passages'},
    ]}
}

export function lookupPassages(tool,goal,project,metadata,scenarios){
  const rows=tool==='search_project_notes'?projectNotes(project.content):architectureNotes(metadata,scenarios)
  return retrieve(goal,rows)
}
