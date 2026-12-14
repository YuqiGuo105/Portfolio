export function videoTime(ms) {
  return Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0')
    + (ms % 1000 ? String(ms % 1000 / 1000).slice(1) : '');
}

export function watchPath(id, startMs = 0) {
  return '/videos?video=' + encodeURIComponent(id) + '&t=' + startMs / 1000;
}

export function videoIntent(text) {
  if (!/\b(videos?|clips?|demos?)\b|视频|短片|宣传片/i.test(text)) return null;
  if (/\b(upload|delete|edit|generate|create|make|transcod\w*|why|implement|explain)\b|上传|删除|生成|制作|剪辑|转码|如何|怎么实现|为什么/i.test(text)) return null;
  if (/^how\b/i.test(text.trim())) return null;
  if (!/\b(play|watch|find|show|list|recommend|suggest|start)\b|推荐|播放|放一下|看|找|有哪些|列出|给我/i.test(text)
      && !/^(?:.{0,35}\s)?videos?$|^.{0,16}视频$/i.test(text.trim())) return null;
  if (/\b(analytics|statistics|views|visitors|history|quota)\b|播放量|统计|访问量|多少人|访客|记录/i.test(text)) return null;
  const play = /\b(play|watch|start)\b|播放|放一下|我想看/i.test(text)
    && !/\b(recommend|suggest|not|never|without)\b|don['’]t|推荐|不要|别放|不播/i.test(text);
  return { play };
}

const synonyms = [
  ['transactional outbox','outbox'], ['分布式系统','kafka'], ['distributed systems','kafka'], ['卡夫卡','kafka'], ['消息队列','kafka'],
  ['k8s','kubernetes'], ['容器','docker'], ['集群','kubernetes'], ['开源','open source'],
  ['语音','voice'], ['回滚','recover'], ['rollback','recover'], ['恢复','recover'], ['订阅','subscription'],
  ['通知','notification'], ['发布','publish'], ['索引','indexing'], ['介绍','introduction'], ['intro','introduction'],
  ['端到端','end-to-end'], ['测试','testing'], ['死信','dead-letter'], ['重试','retry'], ['搜索','search'],
  ['幂等','idempotent'], ['转码','transcoding'], ['对账','reconciliation'], ['聊天','talknest'],
  ['后端','backend'], ['架构','architecture'], ['阿里巴巴','alibaba'], ['rag','search ai'],
];
const noise = new Set('a an the his your for about me recommend suggest show play find watch video videos demo demos clip clips yuqi please how do does it on of is and or in to where what pr some can you start from give explain my uses using use his explain related which with showing demonstrates demonstrating'.split(' '));
function terms(query) {
  let text = query.normalize('NFKC').toLowerCase();
  for (const [key, value] of synonyms) {
    if (/^[a-z]/.test(key)) text = text.replace(new RegExp('\\b' + key + '\\b', 'g'), value);
    else text = text.replaceAll(key, ' ' + value + ' ');
  }
  return [...new Set((text.match(/[a-z0-9]+/g) || []).filter(t => !noise.has(t)))];
}
function score(text, wanted) {
  const words = new Set(text.toLowerCase().match(/[a-z0-9]+/g) || []);
  return wanted.filter(t => words.has(t)).length;
}
export function videoMatches(videos, query = '') {
  const wanted = terms(query);
  if (!wanted.length && query.trim() && !/^(?:推荐|给我|一些|几个|播放|看|我想|请|视频|短片|全部|\s|recommend|some|videos?|play|show|me|please|demos?)+$/i.test(query.trim())) return [];
  return videos.flatMap(video => {
    const hits = video.moments.map(m => ({ moment: m, rank: score(m.text, wanted) }))
      .filter(hit => hit.rank).sort((a, b) => b.rank - a.rank);
    const meta = video.title + ' ' + video.summary;
    const all = meta + ' ' + video.moments.map(m => m.text).join(' ');
    if (score(all, wanted) !== wanted.length) return [];
    const rank = (hits[0]?.rank || 0) * 10 + score(meta, wanted) + (hits[0]?.moment.source === 'chapter' ? 1 : 0);
    return [{ video, rank, matches: hits.map(h => h.moment) }];
  }).sort((a, b) => b.rank - a.rank);
}
