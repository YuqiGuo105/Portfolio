import SitePolicyPage from '../src/components/SitePolicyPage';
import AnalyticsOptOut from '../src/components/AnalyticsOptOut';

export default function PrivacyPage() {
  return (
    <SitePolicyPage
      title="Privacy"
      description="How Yuqi Guo's portfolio collects, uses, and protects visitor and account information."
      path="/privacy"
      updated="December 6, 2026"
    >
      <p>This policy describes information processed when you browse yuqi.site, use its interactive features, subscribe to updates, or sign in to a protected account.</p>

      <h2>Information collected</h2>
      <p>Article and project comments store the name and message you submit, and are reviewed before publication. Reactions use a first-party, HttpOnly visitor cookie lasting up to one year to remember and remove your choices. Only a keyed anonymous identifier is stored with reactions; names, comments and review records remain until removed by the site owner. This feature does not collect an email address.</p>
      <ul>
        <li><strong>Usage and diagnostics:</strong> page views, interaction events, read progress, referrer, device and browser characteristics, IP address (used for security and to estimate an approximate location), session identifiers, and service errors.</li>
        <li><strong>Information you provide:</strong> contact details, comments, subscription preferences, account information, prompts, and files you intentionally submit to a feature.</li>
        <li><strong>Security records:</strong> authentication, authorization, audit, and abuse-prevention events for protected services.</li>
      </ul>

      <h2>How information is used</h2>
      <p>For public pages, we log browser failures by time, page category, browser family, screen size category, error category and code location. Reports exclude message text, full URLs and chat content. We keep up to 200 recent reports in a restricted cache for up to seven days. Opting out of analytics disables these reports.</p>
      <p>Information is used to operate and secure the site, understand aggregate engagement, improve content and reliability, answer requested AI interactions, deliver subscribed notifications, and troubleshoot failures. Personal information is not sold or used for third-party advertising.</p>
      <p>The visitor globe shows visitors only as counts per metro area, located to about 11 km, and never an individual&apos;s precise location. Flags you plant there, and the live &quot;people here now&quot; markers, are rounded the same way.</p>
      <p>The view counter on the GitHub profile (github.com/YuqiGuo105) counts how often GitHub loads its image. GitHub fetches the image through its own proxy, so the count records no IP address, location or browser of the person viewing the profile.</p>

      <h2>Service providers</h2>
      <p>Limited information may be processed by infrastructure, authentication, database, analytics, email, search, and AI providers that support the requested feature. Access is limited to the purpose of operating the service and subject to provider safeguards.</p>
      <p><strong>Discovery and submission safety:</strong> submitted search queries and text submitted to contact, globe and chat features may be processed by Google AI for relevance and abuse screening. Common email and phone patterns are redacted from screening text, but other personal details you include may remain. Public project and technical article text is used to build recommendation vectors. Uncertain submissions are held privately for administrator review, not automatically published or emailed. Contact and chat review records expire after 30 days and are removed by the next daily cleanup.</p>
      <p><strong>Referral requests:</strong> public referral requests are closed. If you previously submitted a request, your details and résumé are stored privately for Yuqi to review. The introduction you wrote is passed on exactly as you wrote it. When AI screening is switched on, the answers that describe the role and your experience (not the email address or profile link you typed) and the résumé file are processed by Google&apos;s Gemini API to produce an advisory screening score and a short note that help Yuqi review the request. GitHub and LeetCode links found in your answers or résumé are looked up through those services&apos; public APIs (only the account, repository or pull request named in the link is sent to them). Nothing is decided automatically: Yuqi reads every request himself and sets its outcome. The score and the note are seen only by Yuqi. If he refers you, he passes your introduction, the roles, your contact details and your résumé to his employer&apos;s recruiting team, which may include sending them to his work email there; from then on the employer&apos;s own candidate privacy notice applies. If you have a question about your request, send Yuqi a message from the Talk page. The request is deleted 30 days after the last activity on it, and is never kept longer than 180 days. The résumé file is deleted as soon as the request is declined, archived or deleted, and otherwise 30 days after it arrived.</p>
      <p><strong>Visit analytics:</strong> first-party visit analytics is on by default. It stays off when your browser sends Global Privacy Control or Do Not Track, and you can turn it off for this browser with the switch below. Detailed visit records that contain your IP address, browser string and approximate location are kept for up to 30 days; longer-lived statistics keep only a keyed hash of the IP address and an approximate area.</p>
      <AnalyticsOptOut />
      <p>Homepage ordering may use a referral source hint and a 30-minute layout cookie. Unless analytics is off, aggregate interactions help improve ordering, search and recommendations. This learning data is separate from visitor audit records: event deduplication records expire after two days, short-lived attribution records after 26 hours, and aggregate learning rotates after 30 days. Do Not Track, Global Privacy Control and the site&apos;s analytics opt-out select the original homepage layout.</p>
      <p>When you zoom far into the visitor globe, satellite imagery is loaded directly from EOX IT Services GmbH (EOxCloudless), which receives your IP address and the map area requested, as any image server does.</p>
      <p>This site uses Google reCAPTCHA Enterprise on public pages to detect automated abuse without presenting a visual challenge. Google may process browser, device, network, IP address, and interaction signals for this security purpose. Use of reCAPTCHA is subject to the <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">Google Privacy Policy</a> and <a href="https://policies.google.com/terms" target="_blank" rel="noreferrer">Terms of Service</a>.</p>

      <h2>Retention and security</h2>
      <p><strong>Voice conversations:</strong> before your first call the call window says who will process it, and the microphone opens only when you choose Start the call. When you start a call, microphone audio, public page context, and approved profile facts are processed by Alibaba Cloud Qwen (or Google when configured). This site does not save audio recordings. Text transcripts and call metadata are saved in the existing private conversation database for conversation review and troubleshooting, accessible only through protected administrative services. Generated text may include responses you interrupted or did not finish hearing. You can request deletion using the contact below.</p>
      <p><strong>Rated chat answers:</strong> if you rate an answer from the chat assistant, the question you asked and the answer you rated are kept privately with your rating, so that answer quality can be reviewed and improved. Taking the rating back removes that copy. You can request deletion using the contact below.</p>
      <p>Records are retained only as long as reasonably needed for their stated purpose, security, audit, and legal obligations. The platform uses access controls, encrypted transport, protected administrative routes, and least-privilege service authorization. No internet service can guarantee absolute security.</p>

      <h2>Your choices</h2>
      <p>You may avoid optional interactive features, turn off visit analytics for this browser (see Visit analytics above), unsubscribe through an email link, adjust browser storage controls, or request access, correction, or deletion where applicable.</p>

      <h2>Contact</h2>
      <p>Privacy questions or data requests may be sent to <a href="mailto:yuqi.guo17@gmail.com">yuqi.guo17@gmail.com</a>.</p>
    </SitePolicyPage>
  );
}
