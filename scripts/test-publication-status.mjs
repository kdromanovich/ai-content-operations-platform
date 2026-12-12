import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const file = new URL('../workflows/07-ai-video-production-distribution.json', import.meta.url);
const nodes = JSON.parse(readFileSync(file, 'utf8')).nodes;
const code = nodes.find(n => n.name === 'Collect 13 Final Publication Links').parameters.jsCode;
const summarize = new Function('$input', '$', code);
const permalink = (platform, branch) => ({
  youtube: 'https://youtube.com/shorts/v' + branch,
  instagram: 'https://instagram.com/reel/clip' + branch,
  tiktok: 'https://tiktok.com/@studio/video/123' + branch,
  threads: 'https://threads.net/@studio/post/post' + branch,
  vk: 'https://vk.com/wall-501_200' + branch,
})[platform];
const makeGroups = () => [1, 2, 3].map(branch => ({
  branch,
  publication_results: ['youtube','instagram','tiktok','threads',...(branch === 1 ? ['vk'] : [])]
    .map(platform => ({platform, result: { publicUrl: permalink(platform, branch) }})),
}));
function check(groups) {
  const data = summarize({all: () => groups.map(json => ({json}))},
    name => { assert.equal(name, 'Merge Processing Job Context'); const item = {json: {post_id: 'test-1'}}; return {item, first: () => item}; });
  return (Array.isArray(data) ? data[0] : data).json;
}
const incomplete = makeGroups();
incomplete[1].publication_results[0].result = { status: 'pending', postSubmissionId: 'remote-123' };
const waiting = check(incomplete);
assert.equal(waiting.status, 'publishing');
assert.equal(waiting.confirmed_count, 12);
assert.equal(waiting.publication_results.length, 13);
assert.match(waiting.telegram_text, /12\/13/);
const all = check(makeGroups());
assert.equal(all.status, 'published');
assert.equal(all.confirmed_count, 13);
assert.equal(all.post_id, 'test-1');
assert.equal(check(makeGroups().slice(0,2)).confirmed_count, 9);
const dup = makeGroups();
dup[0].publication_results.push(dup[0].publication_results[0]);
assert.equal(check(dup).status, 'publishing');
for (const result of [
  {status:'failed', publicUrl:'https://youtube.com/shorts/v1'},
  {data:{status:'processing'}, publicUrl:'https://youtube.com/shorts/v1'},
  {mediaUrl:'https://social.test/upload.mp4'},
  {publicUrl:'https://example.com/post'},
]) {
  const groups = makeGroups();
  groups[0].publication_results[0].result = result;
  assert.equal(check(groups).status, 'publishing');
}
const update = nodes.find(n => n.parameters.tableId === 'video_jobs' && n.parameters.operation === 'update');
assert.equal(update.parameters.fieldsUi.fieldValues.find(f => f.fieldId === 'status').fieldValue, '={{ $json.status }}');
console.log('PASS: 13 destinations, incomplete, duplicate, failed, pending, media-only, placeholder and DB mapping');

import { reconcile } from './reconcile-publications.mjs';
const shared = makeGroups();
shared[1].publication_results[0].result.publicUrl = 'https://youtu.be/v1?feature=share';
assert.equal(check(shared).confirmed_count, 11);
assert.equal(check(shared).publication_results.filter(r => r.reason === 'duplicate_link').length, 2);
const updateEvent = {post_id:'test-1', branch:2, platform:'youtube', submission_id:'remote-123',
  result:{status:'published',publicUrl:'https://youtube.com/watch?v=v2'}};
assert.equal(reconcile(waiting, []).remaining[0].reason,'poll');
const done = reconcile(waiting, [updateEvent, updateEvent]);
assert.equal(done.changes.length, 1);
assert.equal(done.confirmed_count, 13);
assert.deepEqual(done.remaining, []);
assert.equal(reconcile(done, [updateEvent]).changes.length, 0);
assert.throws(() => reconcile(waiting, [{...updateEvent, submission_id:'other'}]), /Mismatched/);
assert.throws(() => reconcile(waiting, [{...updateEvent, post_id:'other'}]), /Mismatched/);
assert.throws(() => reconcile(done, [{...updateEvent, result:{status:'pending'}}]), /Conflicting/);
assert.throws(() => reconcile(waiting, [{...updateEvent, result:{url:'https://youtu.be/v1'}}]), /unique/);
const getFn = (name, ...params) => new Function(...params, nodes.find(n => n.name === name).parameters.jsCode);
const cleanup = getFn('Build Final Cleanup Command', '$json', '$');
const files = () => ({all:() => [{json:{final_file_path:'/files/heygen_video_b1_123_target30_hard35_blotato.mp4'}}]});
assert.equal(cleanup(waiting,files).json.cleanup_command,'echo RETAINED_FOR_REVIEW');
assert.match(cleanup(done,files).json.cleanup_command,/CLEANED_FILES=1/);
const vk = getFn('VK: Publication Result — Set 1', '$json', '$vars');
assert.equal(vk({response:{post_id:321}}, {VK_GROUP_ID:'456'}).json.publicUrl,'https://vk.com/wall-456_321');
assert.equal(vk({response:{post_id:321}}, {}).json.publicUrl,'');
const report = getFn('Prepare Telegram Link Summary','$json','$vars');
assert.equal(report(done,{VIDEO_REPORT_CHAT_IDS:'123,123,-456'}).length,2);
console.log('PASS: retained files, 12/13 -> 13/13, a single transition on duplicate delivery, stale/conflicting events, VK and alert recipient mapping');
if (process.argv.includes('--demo')) {
  console.table([waiting,done].map(x => ({job:x.post_id, links:x.confirmed_count+'/13',status:x.status,changes:x.changes?.length||0,
    cleanup:cleanup(x,files).json.cleanup_command.startsWith('echo') ? 'retain' : 'eligible'})));
}
