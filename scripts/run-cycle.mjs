import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { one, readFixture, run } from "./nodes.mjs";
import { reconcile } from "./reconcile-publications.mjs";

export const options = {
  vars: { CONTENT_OPS_WEBHOOK_SECRET: "fixture-only", WORDPRESS_BASE_URL: "https://example.com" },
  now: {
    toMillis: () => Date.parse("2026-09-01T12:00:00Z"),
    toUTC: () => ({ toISO: () => "2026-09-01T12:00:00Z" }),
  },
};

export function event(file = "wordpress-webhook.json") {
  const body = readFixture("sample-data/" + file);
  delete body.secret;
  return { headers: { "x-content-ops-secret": "fixture-only" }, body };
}

export function stageOne(cursor, ids) {
  const position = one(1, "Loop Until All Posts", cursor);
  const fragments = ids.map(
    (id) =>
      '<div class="tgme_widget_message_text">Example ' +
      id +
      '</div><a href="https://t.me/demo/' +
      id +
      '">Link</a>',
  );
  const parsed = one(1, "Parse Posts", { posts: fragments }, { "Loop Until All Posts": position });
  return one(1, "Prepare Database Result", {}, { "Parse Posts": parsed });
}

export function inbox() {
  const packet = {
    source_id: 3,
    posts: [
      { post_id: 50, title: "Forecast review", text: "Compare expected receipts with invoices." },
      { post_id: 51, title: "Stock buffer", text: "Check the reorder point." },
      { post_id: 52, title: "Weekly closing", text: "Assign each exception an owner." },
    ].map((post) => ({ ...post, external_url: "https://example.com/source/" + post.post_id })),
  };
  const posts = run(2, "Prepare Database Result", packet);
  const writes = run(2, "Build Supabase RPC Body", [...posts, posts[0]]);
  return writes.map(({ insert_body }, i) => ({ ...JSON.parse(insert_body), id: i + 1 }));
}

export function topics(
  rows,
  saveBatch = (posts) => posts.map((post, i) => ({ ...post, id: i + 4 })).reverse(),
) {
  const context = {
    "Prepare Curation Inputs": { chat_id: 77 },
    "Filter Used Posts": { new_posts: rows },
  };
  const response = { posts: rows.map((row) => ({ post_id: row.id })) };
  const database = one(3, "Parse 3 Database Topics", { output: response }, context);
  const allNews = ["Invoicing", "Payment terms", "Inventory", "Procurement"].map((title, i) => ({
    title,
    description: "A fictional report on " + title,
    link: "https://example.com/news/" + i,
    source: "Source " + i,
  }));
  const selection = one(
    3,
    "Parse 4 RSS Topics",
    { text: "[]" },
    { "Parse RSS Items": { allNews } },
  );
  const batch = one(3, "Prepare RSS Topics for Storage", selection);
  const saved = saveBatch(JSON.parse(batch.insert_body));
  const rss = one(3, "Normalize 4 RSS Topics", saved, {
    ...context,
    "Parse 4 RSS Topics": selection,
  });
  return one(3, "Build 7-Topic Digest", [database, rss]);
}

export function editor(data) {
  const trigger = {
    "Telegram Command and Callback Trigger": {
      callback_query: {
        from: { id: 77, is_bot: false },
        message: { message_id: 23, chat: { type: "private", id: 77 } },
        data,
      },
    },
  };
  const settings = one(
    4,
    "Prepare Settings",
    [{ setting_key: "admin_chat_id", setting_value: "77" }],
    trigger,
  );
  return one(
    4,
    "Parse Telegram Callback",
    {},
    { ...trigger, "Prepare Settings": settings },
    options,
  );
}

export function videoReceipts(context, save = (receipt) => receipt) {
  const variants = [1, 2, 3].map((branch) => ({
    branch,
    spoken_script: "Review the cash flow forecast for week " + branch + ".",
  }));
  const selected = one(
    7,
    "Parse and Validate 3 Content Sets",
    { content: JSON.stringify({ variants }) },
    { "Merge Processing Job Context": context },
  );
  const groups = selected.variants.map(({ branch }) => {
    const id = "render-" + branch;
    const clip = one(
      7,
      "HeyGen " + branch + ": Parse Status",
      {
        data: {
          id,
          status: "completed",
          video_url: "https://example.com/fictional/clip-" + branch + ".mp4",
        },
      },
      { ["HeyGen " + branch + ": Store Video ID"]: { heygen_video_id: id, branch } },
    );
    assert.equal(clip.heygen_status, "completed");
    const links = {
      YouTube: "https://youtube.com/shorts/demo" + branch,
      Instagram: "https://instagram.com/reel/demo" + branch,
      TikTok: "https://tiktok.com/@example/video/1230" + branch,
      Threads: "https://threads.net/@example/post/demo" + branch,
    };
    const results = Object.entries(links).map(([platform, publicUrl]) => {
      const submission = { postSubmissionId: platform + "-" + branch };
      const pending = platform === "YouTube" && branch === 2;
      const receipt = pending ? { status: "processing" } : { status: "published", publicUrl };
      return one(7, platform + ": Publication Result — Set " + branch, receipt, {
        [platform + ": Publish — Set " + branch]: submission,
      });
    });
    if (branch === 1)
      results.push(
        one(
          7,
          "VK: Publication Result — Set 1",
          { response: { post_id: 77 } },
          {},
          { vars: { VK_GROUP_ID: "900" } },
        ),
      );
    return one(7, "Collect Platform Links — Set " + branch, results.map(save));
  });
  return one(7, "Collect 13 Final Publication Links", groups, {
    "Merge Processing Job Context": context,
  });
}

export function cycle() {
  const log = ["Offline exercise / synthetic provider responses / no network"];
  let cursor = {
    channel_name: "demo",
    iteration: 0,
    max_iterations: 5,
    total_posts_collected: 0,
    oldest_post_id: "",
  };
  for (const ids of [[10, 10, 9], [9, 8], [8]]) cursor = stageOne(cursor, ids);
  assert.equal(cursor.total_posts_collected, 3);
  assert.equal(cursor.continue_loop, false);
  log.push(
    "01  Source archive     " +
      cursor.total_posts_collected +
      " posts, " +
      cursor.iteration +
      " pages. Stop on repeated cursor.",
  );
  const rows = inbox();
  assert.equal(rows.length, 3);
  log.push("02  Website            4 input records, " + rows.length + " unique writes prepared.");
  const digest = topics(rows);
  const buttons = one(3, "Format Telegram Topic Digest", digest);
  log.push(
    "03  Topic selection    " +
      digest.rss_count +
      " RSS + " +
      digest.supabase_count +
      " database. Choose " +
      buttons.button5_callback +
      ".",
  );
  const selected = editor(buttons.button5_callback);
  assert.equal(selected.post_id, rows[0].id);
  const decision = editor("publish_now:1:v2");
  assert.equal(decision.revision, 2);
  log.push(
    "04  Editorial          Editor chose draft " +
      decision.draft_id +
      ", revision " +
      decision.revision +
      ".",
  );
  const job = one(
    5,
    "Filter Ready Posts",
    [
      { id: 2, status: "scheduled", scheduled_at: "2026-09-02T00:00:00Z" },
      { id: 1, status: "scheduled", scheduled_at: "2026-09-01T09:00:00Z" },
    ],
    {},
    options,
  );
  const pending = event();
  pending.body.post.post_status = "pending";
  assert.throws(
    () => one(6, "Normalize Webhook or Manual Input", pending, {}, options),
    /published/,
  );
  log.push(
    "05  WordPress          Overdue job " + job.id + " selected. Pending article cannot fan out.",
  );
  const normalized = one(6, "Normalize Webhook or Manual Input", event(), {}, options);
  const claims = one(
    6,
    "Continue Unstarted Channels",
    { post_id: String(normalized.body.post.ID), channels: ["telegram", "vk", "max", "threads"] },
    { "Normalize Webhook or Manual Input": normalized },
  );
  const delivery = {
    claimed: true,
    post_id: String(claims.body.post.ID),
    channel: "telegram",
    token: "local",
  };
  const permitted = one(6, "Check Telegram Claim", delivery, {
    "Normalize Webhook or Manual Input": normalized,
  });
  const telegram = one(
    6,
    "Assess Telegram Receipt",
    { ok: true, result: { message_id: 84 } },
    { "Check Telegram Claim": permitted, "Telegram Safe Caption": { caption: "Weekly review" } },
  );
  assert.equal(telegram.receipt.state, "confirmed");
  const retry = run(6, "Check Telegram Claim", { claimed: false });
  assert.equal(retry.length, 0);
  log.push(
    "06  Text delivery      WordPress publish accepted. Telegram " +
      telegram.receipt.state +
      ", duplicate stopped.",
  );
  const video = one(7, "Normalize Webhook Input", event("video-webhook.json"), {}, options);
  assert.equal(video.post_id, String(normalized.body.post.ID));
  assert.equal(video.title, normalized.body.post.post_title.trim());
  assert.equal(video.source_url, normalized.body.post.post_permalink);
  const prepared = one(7, "Require Normalized Publication", video);
  const context = one(
    7,
    "Evaluate Existing Job",
    { post_id: video.post_id, claimed: true },
    { "Require Normalized Publication": prepared },
  );
  const first = videoReceipts(context);
  const jobSnapshot = { post_id: first.post_id, publication_results: first.publication_results };
  const update = {
    post_id: first.post_id,
    branch: 2,
    platform: "youtube",
    submission_id: "YouTube-2",
    result: {
      postSubmissionId: "YouTube-2",
      status: "published",
      publicUrl: "https://youtube.com/shorts/demo2",
    },
  };
  const pendingVideo = reconcile(jobSnapshot, []);
  assert.equal(pendingVideo.confirmed_count, 12);
  assert.equal(pendingVideo.remaining[0].submission_id, update.submission_id);
  log.push(
    "07  Video receipts     " +
      pendingVideo.confirmed_count +
      "/13 " +
      pendingVideo.status +
      ". Waiting for " +
      update.submission_id +
      ".",
  );
  const done = reconcile(jobSnapshot, [update, update]);
  assert.equal(done.confirmed_count, 13);
  assert.equal(done.changes.length, 1);
  log.push(
    "    Late response      " +
      done.confirmed_count +
      "/13 " +
      done.status +
      ". Two deliveries, " +
      done.changes.length +
      " change.",
  );
  log.push("    Evidence           13 links received. Audience access unverified.");
  return { log, jobSnapshot, update };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { log, jobSnapshot, update } = cycle();
  console.log(log.join("\n"));
  if (process.argv[2] === "--save" && process.argv.length === 4) {
    const dir = process.argv[3];
    mkdirSync(dir);
    for (const [name, data] of [
      ["waiting", jobSnapshot],
      ["updates", [update, update]],
    ])
      writeFileSync(dir + "/" + name + ".json", JSON.stringify(data, null, 2) + "\n", {
        flag: "wx",
      });
  } else if (process.argv.length > 2) throw Error("Expected --save NEW_DIRECTORY");
}
