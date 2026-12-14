import { useState } from 'react';
import DemoVideo from '../media/DemoVideo';
import { videoTime, watchPath } from '../../lib/media/videoSearch.mjs';

export default function VideoPicks({ picks, play }) {
  const [selected, select] = useState(play ? 0 : -1);
  const [attempt, restart] = useState(0);
  const current = picks[selected];
  return <div style={{marginTop: 10, maxWidth: '100%', minWidth: 0}}>
    {current && <DemoVideo key={current.video.id + attempt} demo={current.video} placement="chat" autoStart startSeconds={current.startMs / 1000} />}
    {picks.map(({video, startMs, text}, index) => <div key={video.id} style={{padding: '10px 0', borderTop: '1px solid #8885'}}>
      <button type="button" style={{color:'inherit', textAlign:'left', padding:0, border:0, background:'none', cursor:'pointer', fontWeight:600}}
        onClick={() => { select(index); restart(n => n + 1); }}>▶ {video.title} · {videoTime(startMs)}</button>
      <div>{text}</div>
      <a href={watchPath(video.id, startMs)}>Video ↗</a>{video.href && <> · <a href={video.href}>Read more ↗</a></>}
    </div>)}
  </div>;
}
