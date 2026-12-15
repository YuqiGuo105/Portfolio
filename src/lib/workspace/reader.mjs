import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Workflow, Database, Search, Mail, Server, User, ArrowLeft, ArrowRight, Layers, Braces, Network, CircleCheck, CircleHelp, MessageCircle, Files, Activity } from 'lucide-react'

const icon = (glyph,size=17) => renderToStaticMarkup(React.createElement(glyph,{size,strokeWidth:1.8,'aria-hidden':true}))
const escape = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const shapes=[User,Database,Network,Search,Layers,Braces,MessageCircle,Server,Mail]
const aliases=['Editor','PostgreSQL','Kafka','OpenSearch','Kafka','RAG index','Kafka','Fan-out','Email']
const subtitles=['Publish','Outbox','Search','Upsert','Retrieval','Embeddings','Notify','Ledger','Deliver']

function diagram(doc,index) {
  const publication=doc.key==='publish-content'
  const points=publication ? [[12,118],[194,118],[378,20],[562,20],[378,118],[562,118],[378,216],[562,216],[746,216]]
    : doc.rows.map((_,i)=>[i<4?60+i*210:690-(i-4)*210,i<4?54:185])
  const parents=publication?[-1,0,1,2,1,4,1,6,7]:points.map((_,i)=>i-1)
  const wires=points.map(([x,y],i)=>{
    if(!i)return ''
    const [u,v]=points[parents[i]]
    const d=x===u ? 'M'+(u+78)+' '+(v+64)+' V'+(y-3)
      : x<u?'M'+u+' '+(v+32)+' H'+(x+159)
      : 'M'+(u+156)+' '+(v+32)+' H'+(x-14)+' V'+(y+32)+' H'+(x-3)
    const live=i===index
    return '<path d="'+d+'" fill="none" stroke="'+(live?'#008569':'#adbbb8')+'" stroke-width="'+(live?2.4:1.6)+'" marker-end="url(#'+(live?'on':'off')+')"/>'
  }).join('')
  const nodes=points.map(([x,y],i)=>{
    const row=doc.rows[i]
    return '<details class="trigger"><summary role="link" aria-label="'+escape(row.label)+'" data-step="'+i+'" '+(index===i?'aria-current="step"':'')+
      ' style="left:'+x/9.14+'%;top:'+y/3+'%;--tone:'+['#536273','#3364ba','#a55c21','#157457','#a55c21','#7952ac','#a55c21','#157457','#3364ba'][i]+'">'+
      '<i>'+icon(shapes[i]||Activity,20)+'</i><span>'+escape(publication?aliases[i]:row.service)+'<small>'+escape(publication?subtitles[i]:row.operation||'Step '+(i+1))+'</small></span></summary></details>'
  }).join('')
  return '<div class="graph"><svg viewBox="0 0 914 300" width="100%" aria-hidden="true"><defs>'+
    ['on','off'].map(id=>'<marker id="'+id+'" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0L6 3L0 6" fill="'+(id==='on'?'#008569':'#adbbb8')+'"/></marker>').join('')+
    '</defs>'+wires+'</svg>'+nodes+'</div>'
}

const css=String.raw`
.row{overflow-wrap:anywhere}.row small{flex:none;max-width:38%}
.guiding{background:#e4f8ed;box-shadow:0 0 0 4px #e4f8ed;color:#124e41;border-radius:4px;scroll-margin-bottom:56px}
section:has(.guiding){padding-bottom:38px}
*{box-sizing:border-box}body{margin:0;color:#192724;background:#fff;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{max-width:1120px;padding:28px 36px 44px;margin:auto}
header,footer,.note,.actions,.row,.brand{display:flex;align-items:center;gap:10px}
header,footer{justify-content:space-between}header{color:#63736f;font-size:13px;padding-bottom:16px;border-bottom:1px solid #e0e6e3}
.brand{font-weight:650;color:#22443e}.brand svg,.note{color:#007b60}
h1{font:normal 38px/1.15 Georgia,serif;letter-spacing:0;margin:22px 0 6px}
p{margin:0;color:#596962}small{font-size:12px;color:#62716f;font-weight:400;display:block}
.trigger{display:block}summary{color:inherit;text-decoration:none;list-style:none;cursor:pointer}summary::-webkit-details-marker{display:none}
.graph{background:radial-gradient(#cfd9d5 0.7px,transparent .9px) 0 0/15px 15px,#f7faf9;border:1px solid #dfe7e2;position:relative;border-radius:8px;margin:24px 0;container-type:inline-size}
.graph>svg{display:block}.graph summary{position:absolute;border:1px solid #d0dcd7;background:white;display:flex;align-items:center;padding:0 1%;gap:6%;border-radius:7px;width:17.07%;height:21.33%;box-shadow:0 2px 3px #152f2310;line-height:1.38;font-weight:600;font-size:1.52cqw}
.graph summary i{display:grid;place-items:center;width:3.3cqw;height:3.3cqw;background:color-mix(in srgb,var(--tone) 10%,white);color:var(--tone);border-radius:6px;flex:none}
.graph i svg{width:2.1cqw}.graph small{font-size:1.3cqw;text-transform:capitalize}
.graph summary[aria-current],.row[aria-current]{border-color:#00856b;background:#e4f9ef;box-shadow:0 0 0 3px #10a37724;color:#005e4a}
summary:hover{background:#edf7f3}.note{font-size:13px;font-weight:600}.note span{font:12px ui-monospace,monospace;padding:3px 7px;border-radius:4px;background:#e2f6ed}
h2{font-size:21px;margin:8px 0 4px}section{min-height:117px}footer{border-top:1px solid #e3eae7;margin-top:15px;padding-top:14px}
.actions summary{padding:7px 11px;border:1px solid #d6dfdc;border-radius:6px;display:flex;align-items:center;gap:8px;font-size:13px}
.actions .trigger:last-child summary{background:#086b55;color:#fff;border-color:transparent}.rows{margin:22px 0;display:grid;gap:6px}.row{border:1px solid #e0e6e3;border-radius:6px;padding:9px 12px;font-weight:550}.row small{margin-left:auto}.row svg{color:#087a61;flex:none}.row.gap svg{color:#b15a19}
@media(min-width:611px) and (max-height:750px){main{padding:18px 32px 12px}header{padding-bottom:10px}h1{margin-top:14px}.graph{margin:16px auto}section{min-height:96px}footer{margin-top:10px;padding-top:10px}}
@media(max-width:610px){main{padding:16px}header{font-size:12px;padding-bottom:10px}h1{font-size:28px;margin-top:16px}p{font-size:14px}.graph{display:grid;grid-template-columns:repeat(3,1fr);padding:7px;gap:6px;margin:15px 0}.graph>svg,.graph i{display:none!important}.graph summary{position:static;width:auto;height:auto;min-height:54px;font-size:12px;justify-content:center;text-align:center;overflow-wrap:anywhere}.graph small{font-size:10px}h2{font-size:18px}footer small{display:none}.actions{width:100%;justify-content:space-between}}
`

// A script-free, navigable document shared by the visitor iframe and isolated browser.
export function renderReader(doc,index,overview=false) {
  const row=doc.rows[index]
  const isList=['agent','brief','match','pull','jobs'].includes(doc.key)
  const rows=isList
    ? '<div class="rows">'+doc.rows.map((r,i)=>'<details class="trigger"><summary role="link" data-step="'+i+'" class="row '+(r.gap?'gap':'')+'" '+(index===i?'aria-current="step"':'')+'>'+icon(r.gap?CircleHelp:doc.key==='match'?CircleCheck:Files)+escape(r.label)+'<small>'+escape(r.service)+'</small></summary></details>').join('')+'</div>'
    : diagram(doc,index)
  const title=escape(doc.title)
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+title+'</title><style>'+css+'</style></head><body><main>'+
    '<header><span class="brand">'+icon(Workflow,20)+(isList?'Research notes':'Architecture lab')+'</span><span>'+escape(row.service)+'</span></header>'+
    '<h1>'+title+'</h1><p'+(overview?' id="evidence"':'')+'>'+escape(doc.summary)+'</p>'+rows+
    '<section><div class="note"><span>'+String(index+1).padStart(2,'0')+' / '+String(doc.rows.length).padStart(2,'0')+'</span>'+escape(row.service)+'</div>'+
    '<h2>'+escape(row.label)+'</h2><p'+(overview?'':' id="evidence"')+'>'+escape(row.detail)+'</p></section>'+
    '<footer><small>'+escape(new URL(row.url||doc.source).host)+'</small><div class="actions">'+
    (index?'<details class="trigger"><summary role="link" data-step="'+(index-1)+'">'+icon(ArrowLeft)+'Back</summary></details>':'')+
    (index<doc.rows.length-1?'<details class="trigger"><summary role="link" data-step="'+(index+1)+'">Next'+icon(ArrowRight)+'</summary></details>':'<details class="trigger"><summary role="link" data-step="0">Start over</summary></details>')+'</div></footer></main></body></html>'
}
