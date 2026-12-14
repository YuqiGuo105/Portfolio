import test from 'node:test';
import assert from 'node:assert/strict';
import { withVideos, parseCaptions, indexDemo, visibleDemo, videoRows } from '../src/lib/media/videoLibrary.mjs';
import { videoMatches, videoIntent, videoTime } from '../src/lib/media/videoSearch.mjs';

const demo = indexDemo({id:'content', title:'Content', summary:'Publishing', seconds:24, contentId:'project:abc',
  href:'/work-single/abc', qualities:[{}], chapters:[{title:'Publish', seconds:0}, {title:'Outbox + Kafka', seconds:5},
    {title:'Indexing',seconds:10}]}, []);
const intro = indexDemo({id:'intro', title:'Introduction', summary:'', seconds:60, chapters:[]},
  parseCaptions('WEBVTT\n\n1\n00:00:29.650 --> 00:00:31.660\nA leased relay publishes to Kafka.\n\n2\n00:40.300 --> 00:42.599\n<b>Idempotent</b> consumers build projections.', 60000));
test('video search preserves exact times, ranks chapters and captions, and never includes assets', () => {
  const rows = videoRows([intro,demo], '推荐 Kafka 视频');
  assert.equal(rows[0].url, '/videos?video=content&t=5');
  assert.equal(rows[1].url, '/videos?video=intro&t=29.65');
  assert.equal(videoTime(2250),'0:02.25');
  assert.equal(videoTime(60000),'1:00');
  assert.equal(videoMatches([intro], '幂等')[0].matches[0].startMs,40300);
  assert.equal(videoMatches([demo], 'Kafka')[0].matches[0].endMs,10000);
  assert.deepEqual(videoMatches([demo], '火星土豆'),[]);
  assert.ok(!JSON.stringify(rows).includes('qualities'));
});
test('invalid captions cannot produce fabricated timestamps or markup', () => {
  assert.deepEqual(parseCaptions('WEBVTT\n\n00:50.000 --> 00:45.200\nNo\n\n00:80.000 --> 00:90.000\nNo', 60000), []);
  assert.equal(intro.moments[1].text,'Idempotent consumers build projections.');
});
test('only valid demo placements with a visible parent qualify', () => {
  assert.equal(visibleDemo(demo,new Set(['abc']),new Set()),true);
  assert.equal(visibleDemo(demo,new Set(),new Set(['abc'])),false);
  assert.equal(visibleDemo({...demo,href:'/work-single/def'},new Set(['abc']),new Set()),false);
});
test('recommendations do not autoplay and unrelated requests stay with the agent', () => {
  assert.equal(videoIntent('推荐 Kafka 视频').play,false);
  assert.equal(videoIntent('Do not play a video').play,false);
  assert.equal(videoIntent('播放 Kafka 视频').play,true);
  assert.equal(videoIntent('Explain video transcoding'),null);
  assert.equal(videoIntent('Kafka'),null);
});

test('video coverage is optional for text search and does not alter a filtered page', async () => {
  const result = { results: [{ title: 'Kafka' }], total: 1 };
  assert.equal((await withVideos(result, 'Kafka', async () => [demo])).total, 2);
  assert.equal(result.results.length, 1);
  assert.equal(await withVideos(result, 'Kafka', async () => { throw Error('offline'); }), result);
  await assert.rejects(withVideos(Promise.reject(Error('search down')), 'Kafka', async () => [demo]));
});

test('phrase searches match the evidence without relying on a project tag', () => {
  assert.equal(videoRows([demo], 'Show me how Yuqi uses Kafka')[0].url, '/videos?video=content&t=5');
  assert.equal(videoRows([demo], 'Kafka transactional outbox')[0].url, '/videos?video=content&t=5');
  assert.equal(videoIntent('How does the video player work?'),null);
  assert.equal(videoIntent('show video analytics'),null);
});
