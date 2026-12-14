import architecture from '../../../docs/architecture/platform-interactive-lab.json'
import platform from '../../../scripts/portfolio-platform-project.json'
import { researchBrief } from './brief.mjs'
import { portfolioTour, videoTask } from './portfolio.mjs'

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

export function research(goal) {
  const rule=routeGoal(goal)
  const clip=videoTask(goal)
  if(clip)return clip
  if(rule==='brief')return researchBrief(goal,project,componentMetadata,scenarios)
  if(rule!=='match'){
    const tour=portfolioTour(goal)
    if(tour)return tour
  }
  return {...portfolioEvidence(rule,goal),planner:'Portfolio workflows'}
}
