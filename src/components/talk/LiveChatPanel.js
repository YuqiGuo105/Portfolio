import { useId, useState } from "react";
import Image from "next/image";
import { ArrowUpRight, CalendarDays, MessageCircle, Phone, Video } from "lucide-react";
import { TALKNEST_URL } from "./links";
import styles from "./Talk.module.css";

const options = [
  { label: "Text", icon: MessageCircle, hint: "Text anytime. Messages are saved even if I’m offline." },
  { label: "Voice", icon: Phone, hint: "When we’re both online, tap the phone icon in chat." },
  { label: "Video", icon: Video, hint: "When we’re both online, tap the camera icon in chat." },
  { label: "Meeting", icon: CalendarDays, hint: "Suggest a time and time zone in chat to plan a call." },
];

// TalkNest deep-links to the conversation, not to a call or calendar booking.
export default function LiveChatPanel({ onMessage }) {
  const group = useId();
  const [selected, setSelected] = useState(options[0]);
  return (
    <div className={styles.hub}>
      <div className={styles.explain}>
        <div className={styles.chatHeader}>
          <Image src="/assets/images/talknest-cover.webp" alt="" width={72} height={72} />
          <div>
            <h3 className={styles.panelTitle}>Chat with me on TalkNest</h3>
            <p>Sign in with Google or email to go straight to our chat.</p>
          </div>
        </div>
        <fieldset className={styles.chatOptions}>
          <legend className={styles.srOnly}>How would you like to connect?</legend>
          {options.map(option => {
            const Icon = option.icon;
            return (
              <label key={option.label}>
                <input type="radio" name={group} value={option.label} checked={selected === option}
                  onChange={() => setSelected(option)} />
                <span><Icon size={18} aria-hidden="true" />{option.label}</span>
              </label>
            );
          })}
        </fieldset>
        <p className={styles.chatHint} aria-live="polite">{selected.hint}</p>
        <div className={styles.chatActions}>
          <a className={styles.primary} href={TALKNEST_URL} target="_blank" rel="noopener noreferrer" aria-describedby={group}>
            Open TalkNest <ArrowUpRight size={17} aria-hidden="true" />
          </a>
          <button type="button" className={styles.textButton} onClick={onMessage}>Send a message instead</button>
        </div>
        <p className={styles.chatNote} id={group}>New tab · First load may take up to a minute.</p>
      </div>
    </div>
  );
}
