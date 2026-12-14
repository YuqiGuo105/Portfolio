import Link from 'next/link';
import SeoHead from '../src/components/SeoHead';
import { publicArchitectureEvolution } from '../src/lib/publicArchitectureEvolution.mjs';
import data from '../docs/architecture/platform-evolution.json';
import s from '../styles/Library.module.css';

const incidents = publicArchitectureEvolution(data).milestones.filter(m => m.type === 'incident').reverse();
const contributions = [
  ['Spring AI Alibaba', 'alibaba/spring-ai-alibaba', 4491, 'Resume an agent after approval', 'The agent lost its shell after a pause. The fix recovers the session when execution resumes.'],
  ['Google LangExtract', 'google/langextract', 385, 'Retry the failed request', 'A temporary provider error could fail the entire document. Bounded retries target the failed request.'],
  ['Kubernetes Java Client', 'kubernetes-client/java', 4868, 'Patch a custom resource', 'A runnable example and tests show the request the Java client sends when patching a custom resource.'],
];
export default function EngineeringLab() {
  return <main className={s.page}><SeoHead title="Engineering Lab | Yuqi Guo" description="Investigate real incidents and review open source pull requests." url="/engineering-lab"/>
    <div className={s.wrap}>
      <nav className={s.nav}><Link href="/">← Yuqi Guo</Link><Link href="/videos">Videos ↗</Link></nav>
      <header><span className={s.kicker}>Engineering Lab</span><h1>Investigate an incident</h1>
        <p>Start with the symptom. Where would you look first? Reveal each step to compare your reasoning with the investigation.</p>
        <div className={s.links}><a href="#contributions">Open source ↓</a><Link href="/architecture#evolution">Architecture timeline ↗</Link></div>
      </header>
      <div className={s.cases}>{incidents.map(m=><article key={m.id} className={s.card} id={m.id}>
        <div className={s.copy}><span className={s.kicker}>{m.date}</span>
          <h2>{m.title.replace(/^Incident: /,'')}</h2><p>{m.summary}</p>
          {m.sections.map((step,i)=><details key={i}><summary>0{i+1}　{step.label}</summary><p>{step.text}</p></details>)}
          <details><summary>Commit evidence</summary>{m.evidence.map(e=><p key={e.url}><a href={e.url}>{e.title} ↗</a></p>)}</details>
          <a href={m.url}>View timeline ↗</a>
        </div></article>)}</div>
      <header id="contributions"><span className={s.kicker}>Selected contributions</span><h2>Open source</h2>
        <div className={s.links}><Link href="/videos?video=open-source">Watch the PR walkthrough ↗</Link>
          <Link href="/work-single/0470298d-c74d-4d4b-be33-d948b033002a">Read the case study ↗</Link></div>
      </header>
      <div className={s.grid}>{contributions.map(([name,repo,pr,title,copy])=><article key={repo} className={s.card}>
        <div className={s.copy}><span className={s.kicker}>{name}</span><h2>{title}</h2><p>{copy}</p>
          <a href={'https://github.com/'+repo+'/pull/'+pr}>Review PR #{pr} ↗</a></div>
      </article>)}</div>
    </div>
  </main>;
}
