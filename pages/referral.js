import Link from "next/link";
import { talkPreviewEnabled } from "../src/lib/talkPreview.mjs";
import { Check } from "lucide-react";
import Layout from "../src/layout/Layout";
import SeoHead from "../src/components/SeoHead";
import TalkHub from "../src/components/talk/TalkHub";
import { TALK_PATH } from "../src/components/talk/links";
import styles from "../styles/ReferralPage.module.css";

// The referral form at its own address, so a link sent to someone previews as what it is.
// The preview names no company: it says "Ask for a referral" and nothing else. The pitch does not
// name the employer either; the form names it where an applicant has to know it (which postings),
// and the note under the form says the page is personal and not run by the employer.
// Same static page as /talk in every other respect: the company comes from the work history
// when the page is generated, and the page is regenerated in the background.
export async function getStaticProps() {
  if (!talkPreviewEnabled()) return { notFound: true };
  const { referralRuntime } = await import("../src/lib/referral/runtime.mjs");
  const { publicAvailability } = await import("../src/lib/referral/availability.mjs");
  const state = await referralRuntime().availability.get();
  return { props: { referral: publicAvailability(state) }, revalidate: state.known ? 300 : 30 };
}

export default function ReferralPage({ referral }) {
  const company = referral?.company || "";
  return (
    <Layout>
      <SeoHead
        title="Ask for a referral"
        description="Ask Yuqi Guo for a referral. Every request gets a full evaluation from his own AI screening system and is read by him personally, and you can follow yours on a status page."
        url="/referral"
      />
      <section className={`section ${styles.page}`}>
        <div className="container">
          <div className={styles.inner}>
            <div className={styles.hero}>
              <div>
                <h1 className={styles.title}>Let me put your name forward.</h1>
                <p className={styles.lead}>
                  A referral sends your application in with my name on it. Tell me the role and send your résumé;
                  I read every request myself before I refer anyone.
                </p>
                <a className={styles.start} href="#referral-form">Start my request</a>
                <p className={styles.terms}>Free, always. About five minutes. One request per person.</p>
              </div>
              {/* An illustration of what is being asked for; it holds no data. */}
              <div className={styles.slip} aria-hidden="true">
                <p className={styles.slipHead}><span>Referral request</span><span>No. R-2026</span></p>
                <dl className={styles.fields}>
                  <div><dt>Candidate</dt><dd className={styles.blank}>Your name here</dd></div>
                  <div><dt>Role</dt><dd className={styles.blank}>The opening you choose</dd></div>
                  <div><dt>Referred by</dt><dd>Yuqi Guo, Software Engineer</dd></div>
                </dl>
                <div className={styles.slipFoot}>
                  <p className={styles.signature}>Yuqi Guo<small>Referring employee</small></p>
                  <span className={styles.stamp}>Referred</span>
                </div>
              </div>
            </div>

            <ol className={styles.steps}>
              <li>
                <h2>Tell me the role</h2>
                <p>Pick up to three openings, add a short introduction and attach your résumé.</p>
              </li>
              <li>
                <h2>Get a full evaluation</h2>
                <p>My own AI screening system reads your whole background and résumé, usually within a minute, so every request gets a careful look.</p>
              </li>
              <li>
                <h2>Follow it to the referral</h2>
                <p>A private status page shows every stage. I read each request myself and decide whether to refer you.</p>
              </li>
            </ol>

            <ul className={styles.promises}>
              <li><Check size={18} aria-hidden="true" /><span><strong>Free.</strong> I never charge for a referral, and nobody should ask you to pay for one.</span></li>
              <li><Check size={18} aria-hidden="true" /><span><strong>Tracked the whole way.</strong> Your own status page follows the request from the moment you send it to the outcome.</span></li>
              <li><Check size={18} aria-hidden="true" /><span><strong>Help when you need it.</strong> Stuck on the form or have a question about your request? <Link href={TALK_PATH}><a>Message me</a></Link> and I will help.</span></li>
            </ul>

            <div className={styles.form} id="referral-form">
              <h2 className={styles.formTitle}>Your request</h2>
              <TalkHub mode="page" initialIntent="referral" referral={referral} syncUrl={false} only="referral" />
            </div>
            <p className={styles.other}>
              Not after a referral? <Link href={TALK_PATH}><a>Send me a message or chat live</a></Link>.
            </p>
            <p className={styles.disclaimer} data-referral-disclaimer>
              This is my personal page. It is not run, reviewed or endorsed by {company || "my employer"}.
              A referral passes your application to the company&apos;s recruiting team, who alone decide on
              interviews and offers; it is not a promise of either.
            </p>
          </div>
        </div>
      </section>
    </Layout>
  );
}
