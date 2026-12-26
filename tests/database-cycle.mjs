// Exercise actual Code-node handoffs with the transaction functions. No HTTP or social accounts.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { one, run } from "../scripts/nodes.mjs";
import { editor, event, inbox, options, topics, videoReceipts } from "../scripts/run-cycle.mjs";
import { reconcile } from "../scripts/reconcile-publications.mjs";

if (process.env.PGHOST !== "127.0.0.1" || process.env.CONTENT_TEST_DB !== "disposable") {
  throw Error("Run via scripts/test-coordination.sh on a fresh local cluster.");
}

// Every call reconnects. Only constant SQL is used, with psql's quoted literal binding.
// The fixture uses synthetic payloads only.
function sql(statement, data = {}) {
  const output = execFileSync(
    "psql",
    ["-XqAt", "-v", "ON_ERROR_STOP=1", "-v", "item=" + JSON.stringify(data)],
    {
      encoding: "utf8",
      input: "set role content_workflow;\n" + statement + ";\n",
    },
  ).trim();
  return output === "" ? null : JSON.parse(output);
}

// Ingest the selected fields from 02, then use real IDs for all seven buttons in 03.
const posts = sql(
  `with saved as (
    insert into public.source_content(source_id, external_id, platform, external_url, title, content, published_at)
    select source_id, external_id, platform, external_url, title, content, now()
    from jsonb_to_recordset(:'item'::jsonb) as r(source_id bigint, external_id bigint,
      platform text, external_url text, title text, content text) returning *
  ) select json_agg(saved order by external_id) from saved`,
  inbox(),
);
const digest = topics(posts, (batch) =>
  sql("select json_agg(s order by id desc) from public.content_store_rss(:'item'::jsonb) s", batch),
);
const topic = editor(one(3, "Format Telegram Topic Digest", digest).button5_callback);
assert.equal(topic.post_id, posts[0].id);

// Synthetic draft generator and Telegram message. Review the revision the bot actually displays.
const draft = sql(
  `insert into public.drafts(source_content_id,content,content_type,telegram_message_id)
  select id,content,'post',23 from public.source_content where id=:'item'::bigint
  returning to_jsonb(drafts)`,
  topic.post_id,
);
const reviewed = sql(
  `select to_jsonb(d) from public.content_edit(
  (:'item'::jsonb->>'id')::bigint, (:'item'::jsonb->>'revision')::int,
  (:'item'::jsonb->>'content') || ' Assign an owner.', 23) d`,
  draft,
);
const buttons = one(
  4,
  "Add Editorial Action Buttons",
  reviewed,
).reply_markup.inline_keyboard.flat();
const approval = editor(
  buttons.find((b) => b.callback_data.startsWith("publish_now:")).callback_data,
);
assert.equal(approval.revision, 2);
const queue = `select to_jsonb(p) from jsonb_to_record(:'item'::jsonb)
  as r(draft_id bigint,revision integer,chat_id bigint,action text,scheduled_at timestamptz),
  public.content_queue(r.draft_id,r.revision,r.scheduled_at,r.action='publish_now',r.chat_id) p`;
const job = sql(queue, approval);
assert.equal(sql(queue, approval), null);
assert.equal(job.content, reviewed.content);
assert.equal(job.draft_revision, approval.revision);
assert.equal(job.approved_by, approval.chat_id);
console.log("PASS source ID → digest button → reviewed revision → single approved job");

// Apply the conditional write from 05 with the ID returned by our fictional CMS.
const chosen = one(5, "Filter Ready Posts", job, {}, options);
const reserve = "select to_jsonb(p) from public.content_claim_publication(:'item'::bigint) p";
const claimed = one(5, "Check Acquired Publication", sql(reserve, chosen.id), {
  "Filter Ready Posts": chosen,
});
assert.equal(sql(reserve, chosen.id), null);
const published = event();
const wp = sql(
  `update public.publications set status='awaiting_publish',source='wordpress',
  external_id=:'item'::jsonb->>'post',media_urls=jsonb_build_array(:'item'::jsonb->>'image')
  where id=(:'item'::jsonb->>'job')::bigint and status='processing' returning to_jsonb(publications)`,
  { post: published.body.post.ID, job: claimed.id, image: published.body.post_thumbnail },
);
assert.equal(wp.published_at, null);

const normalized = one(6, "Normalize Webhook or Manual Input", published, {}, options);
const source = { "Normalize Webhook or Manual Input": normalized };
const accept = "select public.content_accept_wp(:'item'::jsonb)";
const channels = one(6, "Continue Unstarted Channels", sql(accept, normalized.body), source);
const start = "select public.content_start(:'item','telegram')";
const allowed = one(6, "Check Telegram Claim", sql(start, channels.body.post.ID), source);
const received = one(
  6,
  "Assess Telegram Receipt",
  { ok: true, result: { message_id: 84 } },
  {
    "Check Telegram Claim": allowed,
    "Telegram Safe Caption": { caption: wp.content },
  },
);
const finished = sql(
  `select public.content_finish(delivery->>'post_id',delivery->>'channel',
  (delivery->>'token')::uuid,receipt) from jsonb_to_record(:'item'::jsonb) as x(delivery jsonb,receipt jsonb)`,
  received,
);
assert.equal(finished.state, "confirmed");
assert.deepEqual(run(6, "Check Telegram Claim", sql(start, channels.body.post.ID), source), []);
assert.deepEqual(sql(accept, normalized.body).channels, ["max", "threads", "vk"]);
console.log(
  "PASS claimed job → pending CMS ID → webhook → one Telegram receipt, three channels still ready",
);

// 07 persists each provider response. Rebuild the snapshot from committed rows after reconnecting.
const video = one(
  7,
  "Require Normalized Publication",
  one(7, "Normalize Webhook Input", event("video-webhook.json"), {}, options),
);
const claimVideo = `select public.content_video_claim(post_id,title,source_url)
  from jsonb_to_record(:'item'::jsonb) as r(post_id text,title text,source_url text)`;
const context = one(7, "Evaluate Existing Job", sql(claimVideo, video), {
  "Require Normalized Publication": video,
});
assert.equal(context.should_continue, true);
assert.equal(sql(claimVideo, video).claimed, false);
const intended = videoReceipts(context, (evidence) =>
  sql("select public.content_save_slot(:'item'::jsonb->>'post_id',:'item'::jsonb->'evidence')", {
    post_id: video.post_id,
    evidence,
  }),
);
const recovered = sql(
  `select jsonb_build_object('post_id',post_id,'publication_results',
  jsonb_agg(evidence order by branch,platform)) from public.content_video_slots
  where post_id=:'item'::jsonb#>>'{}' group by post_id`,
  video.post_id,
);
assert.equal(recovered.publication_results.length, 13);
const report = reconcile(recovered, []);
assert.equal(report.confirmed_count, 12);
assert.deepEqual(report.publication_results, intended.publication_results);
const snapshot = sql(
  `update public.video_jobs set status=:'item'::jsonb->>'status',
  publication_results=:'item'::jsonb->'publication_results',updated_at=now()
  where post_id=:'item'::jsonb->>'post_id' and status='processing' returning to_jsonb(video_jobs)`,
  intended,
);
assert.equal(
  one(7, "Merge Final Publication State", snapshot, {
    "Collect 13 Final Publication Links": intended,
  }).status,
  "publishing",
);
const late = {
  ...report.remaining[0],
  post_id: video.post_id,
  result: { status: "published", publicUrl: "https://youtube.com/shorts/demo2" },
};
const proposal = reconcile(snapshot, [late, late]);
assert.equal(proposal.changes.length, 1);
assert.equal(proposal.confirmed_count, 13);
assert.equal(
  sql(
    "select to_jsonb(status) from public.video_jobs where post_id=:'item'::jsonb#>>'{}'",
    video.post_id,
  ),
  "publishing",
);
console.log(
  "PASS 13 saved slots → 12 links after restart → 13 proposed, one change, no automatic write",
);
