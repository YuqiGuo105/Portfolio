import architecture from '../../../docs/architecture/platform-interactive-lab.json'
import platform from '../../../scripts/portfolio-platform-project.json'
import { researchBrief,lookupPassages } from './brief.mjs'
import { portfolioTour, videoTask, requestsVideo, readPublicStop } from './portfolio.mjs'

const { scenarios, componentMetadata } = architecture
const project = platform.data
const stack = project.technology.split(', ').concat(project.content.match(/\bJava \d+\b/)?.[0] || [])
const names = {
  'publish-content': 'Publishing pipeline', 'track-visitor': 'Visitor analytics',
  'execute-mcp': 'MCP tool execution', 'send-notification': 'Notification delivery',
  'ask-agent': 'AI answer pipeline', match: 'Role fit review',
}
const keys = Object.keys(names)
const triggers = [/publish|outbox|kafka|indexer|发布|发文|投递|卡夫卡/i, /visitor|tracking|analytics|访客|统计|流量/i,
  /\bmcp\b/i, /notif|email|alert|通知|邮件/i, /agent|chat|rag|retriev|助手|对话|检索/i,
  /\b(?:hir(?:e|ing)|jobs?|match|candidate|resume|roles?|skills?|fit|compare)\b|简历|匹配|岗位|招聘|能力|对比|对照/i]
const labels = { operator:'Editor', 'content-control':'Content service', 'search-topic':'Search topic',
  'projection-workers':'Indexer', 'rag-topic':'RAG topic', 'content-notification-topic':'Notification topic',
  'notification-service':'Delivery worker', 'email-provider':'Email provider', visitor:'Visitor', 'portfolio-edge':'Website',
  'agent-runtime':'Agent runtime', 'knowledge-service':'Knowledge', 'model-gateway':'Model gateway',
  'tracking-api':'Tracking API','analytics-topic':'Kafka','analytics-aggregator':'Aggregator','visits-api':'Visits API',
  'mcp-clients':'MCP client','public-mcp':'Public entry','mcp-gateway':'MCP gateway' }
const tech = ['Java','Kafka','Python','Kubernetes','Spring Boot','PostgreSQL','SQL','React','Redis','Valkey','Spark','Flink',
  'OpenSearch','Next.js','Go','Rust','AWS','Docker','Gemini','MCP','TypeScript','C++','GraphQL','pgvector','Cloud Run']
const words = s => s.toLowerCase().match(/[a-z0-9+#]+(?:\.[a-z0-9+#]+)*/g)?.join(' ') || ''
const has = (text, term) => (' '+words(text)+' ').includes(' '+words(term)+' ')

export function routeGoal(goal) {
  if (/\bresearch\b|调研|研究|跨资料/i.test(goal))return 'brief'
  if (triggers[5].test(goal)) return 'match'
  if (/publish|outbox|发布|发文/i.test(goal)) return 'publish-content'
  const i = [1,2,3,4,0].find(index=>triggers[index].test(goal))
  return keys[i] || (tech.some(t=>has(goal,t)) ? 'match' : null)
}

export function portfolioEvidence(key, goal='') {
  if (key==='match') {
    const requested=tech.filter(t=>has(goal,t))
    if (!requested.length) throw Error('Include specific skills, for example Java, Kafka and Spark.')
    if (requested.length>10) throw Error('Please compare up to 10 skills at a time.')
    return {key,title:names[key],summary:'Technology evidence from Portfolio Platform. This is not a hiring recommendation.',
      source:'https://www.yuqi.site/work-single/7c3715bf-7722-4df5-9e83-5d7e9493ea2c',
      rows:requested.map(skill=>{
        const found=stack.find(t=>has(t,skill))
        return {label:skill,service:found?'Documented':'Evidence gap',gap:!found,
          detail:found?found+' appears in the Portfolio Platform technology stack.':'Not established by this project. Further evidence is needed.'}
      })}
  }
  const flow=scenarios.find(item=>item.key===key)
  if(!flow) throw Error('Choose a portfolio workflow or a technical skill comparison.')
  return {key,title:names[key],summary:flow.summary,source:'https://www.yuqi.site/architecture',
    rows:flow.steps.map(({nodeId,label,detail,operation})=>({label,detail,operation,service:labels[nodeId]||nodeId,
      notes:componentMetadata[nodeId]?.reliability || []}))}
}

// Called only as each selected tool starts, not when the plan arrives.
export function openStop(action,goal){
  const {tool,target}=action
  if(tool==='get_project_architecture'||tool==='compare_skills'){
    const document=portfolioEvidence(target,goal)
    return {label:document.title,detail:document.summary,url:document.source,document,
      service:target==='match'?'Skills':'Architecture',notes:document.rows.map(r=>r.label+': '+r.detail)}
  }
  if(tool==='search_project_notes'||tool==='search_architecture'){
    const passages=lookupPassages(tool,goal,project,componentMetadata,scenarios)
    if(!passages.length)return {label:action.label,service:'Evidence gap',gap:true,detail:'No matching public passage was found.'}
    return {...passages[0],notes:passages.slice(1).map(row=>row.detail)}
  }
  return readPublicStop(action)
}

export async function research(goal,skill,call) {
  const rule=routeGoal(goal)
  // A model score is not permission to play media or to compare a role.
  // Defer uncertain queries and explicit user constraints to the local rules.
  const explicitVideo=requestsVideo(goal)
  const explicitTour=/goldman|work history|open[ -]source|高盛|工作经历|开源/i.test(goal) ||
    (/\b(?:blogs?|articles?|writing|projects?)\b|文章|博客|项目/i.test(goal) &&
      !/publishing|publish|index(?:ed|ing)?|architecture|发布|架构|索引/i.test(goal))
  const match=triggers[5].test(goal)&&tech.some(t=>has(goal,t))
  let key=skill
  if(explicitVideo)key='videos'
  else if(rule==='brief')key='brief'
  else if(match)key='match'
  else if(explicitTour)key='tour'
  else if(key==='match'&&!tech.some(t=>has(goal,t)))key=null
  if(!key&&rule&&rule!=='match')key=rule
  let doc
  if(key==='videos'){
    doc=await call('find_videos',()=>videoTask(explicitVideo?goal:'Recommend videos about '+goal))
  }else if(key==='tour'||(!key&&!rule)){
    doc=await call('search_portfolio',()=>portfolioTour(goal))
    key=doc?'tour':rule
  }
  key ||= rule
  if(key==='brief') doc=await researchBrief(goal,project,componentMetadata,scenarios,call)
  else if(key==='match') doc=await call('compare_skills',()=>portfolioEvidence(key,goal))
  else if(!doc&&Object.hasOwn(names,key)){
    doc=await call('get_project_architecture',()=>portfolioEvidence(key,goal))
  }
  if(!doc)throw Error('Choose a portfolio workflow or a technical skill comparison.')
  return {...doc,planner:key===skill?'MiniLM · on device':'Local rules'}
}
