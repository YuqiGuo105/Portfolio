import Layout from "../src/layout/Layout";
import SeoHead from "../src/components/SeoHead";
import TalkHub from "../src/components/talk/TalkHub";
import styles from "../styles/TalkPage.module.css";

export default function TalkPage() {
  return (
    <Layout>
      <SeoHead
        title="Talk with me"
        description="Send Yuqi Guo a message, or chat and call live on TalkNest."
        url="/talk"
      />
      <section className={`section ${styles.page}`}>
        <div className="container">
          <div className={styles.inner}>
            <h1 className={styles.title}>Talk with me</h1>
            <p className={styles.lead}>
              Choose what you came for. Messages land in my inbox; live chat and calls happen on TalkNest.
            </p>
            <TalkHub mode="page" />
          </div>
        </div>
      </section>
    </Layout>
  );
}
