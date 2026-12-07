import { useEffect, useState } from "react";
import { getAnalyticsConsent, privacySignalDenied, setAnalyticsConsent } from "../lib/behaviorAnalytics";
import styles from "../../styles/SitePolicy.module.css";

// The analytics switch the privacy page describes. The choice is kept in this browser (local storage,
// plus the opt-out cookie the server reads for the homepage layout). A browser privacy signal keeps
// analytics off whatever is chosen here, so the switch is not offered then.
export default function AnalyticsOptOut() {
  const [state, setState] = useState(null);
  useEffect(() => { setState({ consent: getAnalyticsConsent(), signal: privacySignalDenied() }); }, []);
  if (!state) return null;
  const on = state.consent === "granted";
  const change = () => {
    setAnalyticsConsent(on ? "denied" : "granted");
    setState({ consent: getAnalyticsConsent(), signal: privacySignalDenied() });
  };
  return (
    <div className={styles.choice} data-analytics-choice role="group" aria-label="Visit analytics in this browser">
      <p role="status">
        {state.signal
          ? "Visit analytics is off in this browser, because it sends Global Privacy Control or Do Not Track."
          : on ? "Visit analytics is on in this browser." : "Visit analytics is off in this browser."}
      </p>
      {!state.signal && (
        <button type="button" className={styles.choiceButton} onClick={change}>
          {on ? "Turn analytics off" : "Turn analytics back on"}
        </button>
      )}
    </div>
  );
}
