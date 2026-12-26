import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { cycle, event, inbox, options, stageOne, topics } from "../scripts/run-cycle.mjs";
import { node, one, run } from "../scripts/nodes.mjs";
import { reconcile } from "../scripts/reconcile-publications.mjs";

const web = "Normalize Webhook or Manual Input";
const movie = "Normalize Webhook Input";
const cursor = {
  channel_name: "demo",
  oldest_post_id: "",
  iteration: 0,
  max_iterations: 2,
  total_posts_collected: 0,
};

test("archive keeps its running total across overlapping pages and stops at the cap", () => {
  const first = stageOne(cursor, [20, 19, 18, 18]);
  assert.equal(first.oldest_post_id, "18");
  assert.equal(first.total_posts_collected, 3);
  assert.equal(first.continue_loop, true);
  const next = stageOne(first, [19, 18, 17, 16]);
  assert.equal(next.total_posts_collected, 5);
  assert.equal(next.reason, "page_limit");
  assert.equal(stageOne(first, [18, 20]).total_posts_collected, 3);
  assert.equal(stageOne(cursor, []).continue_loop, false);
  assert.throws(() => stageOne(next, []), /cursor/);
});

// The n8n Code sandbox lacks the URL global available to Node's fixture adapter.
function websiteLinks(data, fetch_url) {
  const source = {
    "Get Active Theme": { id: 1, keywords: ["news"] },
    "Set Initial Variables": { source_id: 2, source_url: "https://example.com/", fetch_url },
  };
  const code = node(2, "Parse Website Data").parameters.jsCode;
  const [result] = runInNewContext(`(() => {\n${code}\n})()`, {
    URL: undefined,
    $input: { first: () => ({ json: { data } }) },
    $: (name) => ({ first: () => ({ json: source[name] }) }),
  });
  return Array.from(result.json.posts, (post) => post.external_url);
}

const anchors = (...links) => links.map((url) => `<a href="${url}">Daily news</a>`).join("");

test("website links resolve against the fetch address without the URL global", () => {
  const html = anchors(
    "/first#top",
    "story",
    "./story#comments",
    "../last",
    "../../../root",
    "?p=2&amp;sort=recent#top",
    "//media.example.com/item",
    "http://example.com/article",
  );
  const origin = "https://example.com:8443";
  assert.deepEqual(websiteLinks(html, origin + "/a/b/list?p=1#old"), [
    origin + "/first",
    origin + "/a/b/story",
    origin + "/a/last",
    origin + "/root",
    origin + "/a/b/list?p=2&sort=recent",
    "https://media.example.com/item",
    "http://example.com/article",
  ]);
});

test("relative RSS and Atom links use the feed directory and preserve HTTP", () => {
  const base = "http://example.com/feed/";
  const rss = "<rss><channel><item><title>Daily news</title><link>../first</link></item></channel></rss>";
  assert.deepEqual(websiteLinks(rss, base), ["http://example.com/first"]);
  const atom = `<feed>
    <entry><title>Daily news</title><link href="local?x=1&amp;y=2"/></entry>
    <entry><title>Daily news</title><link href="//media.example.com/story"/></entry>
  </feed>`;
  assert.deepEqual(websiteLinks(atom, base), [
    "http://example.com/feed/local?x=1&y=2",
    "http://media.example.com/story",
  ]);
});

test("equivalent HTTP paths share a single article even with dots in the base", () => {
  const html = anchors("story/", "/story/.", "HTTP://192.0.2.1:80/x/%2e%2e/story/#comments");
  assert.deepEqual(websiteLinks(html, "http://192.0.2.1/feed/.."), ["http://192.0.2.1/story/"]);
});

test("website links skip anchors, malformed addresses and unsupported schemes", () => {
  const html = anchors(
    "#section", "javascript:alert(1)", "mailto:editor@example.com", "httpx://example.com/",
    "http:/broken", "///missing-host", "//user@example.com/", "https://bad..host/",
    "//example.com:65536/", "//127.1/", "//192.0.2.999/", "bad path", "bad\\path", "/bad%xx", "/good",
  );
  assert.deepEqual(websiteLinks(html, "https://example.com/"), ["https://example.com/good"]);
  assert.deepEqual(websiteLinks(anchors("/a", "b", "//example.com/c"), "file:///page"), []);
});

test("separate source IDs survive a batch. Conflicting reuse fails before writes", () => {
  const post = { post_id: 8, text: "Source text" };
  const packet = [1, 2].map((source_id) => ({ source_id, posts: [post, post] }));
  const expanded = run(2, "Prepare Database Result", packet);
  const pack = (rows) =>
    run(2, "Build Supabase RPC Body", rows).map((r) => JSON.parse(r.insert_body));
  assert.deepEqual(
    pack(expanded).map((r) => r.source_id),
    [1, 2],
  );
  assert.throws(() => pack([...expanded, { ...expanded[0], text: "Different" }]), /Conflicting/);
  for (const post_id of [null, false, "8x", "3.2", -9, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => pack([{ ...expanded[0], post_id }]), /Invalid/);
});

test("database selections use known IDs, stored URLs and actual article text", () => {
  const records = inbox();
  const context = {
    "Filter Used Posts": { new_posts: records },
    "Prepare Curation Inputs": { chat_id: 77 },
  };
  const parse = (ids) =>
    one(
      3,
      "Parse 3 Database Topics",
      {
        output: JSON.stringify(
          ids.map((id) => ({ id, content: "fabricated", external_url: "untrusted" })),
        ),
      },
      context,
    );
  assert.equal(parse([1, 2, 3]).posts[1].content, records[1].content);
  assert.equal(parse([1, 2, 3]).posts[1].external_url, records[1].external_url);
  for (const ids of [
    [1, 2],
    [1, 2, 99],
    [1, 2, 2],
    [true, 2, 3],
    [1, 2, 3, 4],
  ])
    assert.throws(() => parse(ids));
  const digest = topics(records);
  assert.deepEqual(
    digest.posts.map((post) => post.post_id),
    [4, 5, 6, 7, 1, 2, 3],
  );
  const rss = { source_type: "rss", chat_id: 77, posts: digest.posts.slice(0, 4) };
  const db = { source_type: "supabase", chat_id: 77, posts: digest.posts.slice(4) };
  assert.throws(() =>
    one(3, "Build 7-Topic Digest", [rss, { ...db, posts: db.posts.slice(0, 1) }]),
  );
  db.posts[0].post_id = 4;
  assert.throws(() => one(3, "Build 7-Topic Digest", [rss, db]), /duplicate/);
});

test("misaligned RSS writes never fall back to row position", () => {
  const posts = topics(inbox()).posts.slice(0, 4);
  const data = posts.map((p) => ({ ...p, id: p.post_id }));
  assert.match(node(3, "Store 4 RSS Topics").parameters.url, /content_store_rss/);
  assert.throws(() =>
    one(3, "Normalize 4 RSS Topics", [{ ...data[0], id: [4] }, ...data.slice(1)], {
      "Parse 4 RSS Topics": { posts },
    }),
  );
  data[0].external_url = "https://example.com/some-other-story";
  assert.throws(() => one(3, "Normalize 4 RSS Topics", data, { "Parse 4 RSS Topics": { posts } }));
});

test("editor must match both the actor and the private chat. Approval carries a revision", () => {
  const trigger = {
    "Telegram Command and Callback Trigger": {
      callback_query: {
        from: { id: 44, is_bot: false },
        message: { chat: { id: 44, type: "private" }, message_id: 88 },
        data: "publish_now:4:v3",
      },
    },
  };
  const prepare = (value) =>
    one(4, "Prepare Settings", [{ setting_key: "admin_chat_id", setting_value: value }], trigger);
  assert.equal(prepare("44x").authorized, false);
  assert.equal(prepare("100000001").authorized, false);
  const action = () =>
    run(
      4,
      "Parse Telegram Callback",
      {},
      { ...trigger, "Prepare Settings": prepare("44") },
      options,
    );
  assert.equal(action()[0].revision, 3);
  const query = trigger["Telegram Command and Callback Trigger"].callback_query;
  for (const data of [
    "publish_now:4",
    "publish_now:4x:v3",
    "schedule_post:4:v3:other",
    "publish_now:4:v3:1h",
  ]) {
    query.data = data;
    assert.deepEqual(action(), []);
  }
  query.data = "publish_now:4:v3";
  query.message.chat.type = "group";
  assert.deepEqual(action(), []);
  query.message.chat.type = "private";
  query.from.id = 100000001;
  assert.deepEqual(action(), []);
});

test("the oldest due record wins and an empty database reservation cannot publish", () => {
  const jobs = [
    { id: 4, status: "scheduled", scheduled_at: "2026-09-02T00:00:00Z" },
    { id: 3, status: "pending", scheduled_at: "2026-09-01T11:58:00Z" },
    { id: 2, status: "scheduled", scheduled_at: "2026-09-01T09:00:00Z" },
    { id: 1, status: "processing" },
  ];
  assert.equal(one(5, "Filter Ready Posts", jobs, {}, options).id, 2);
  assert.deepEqual(run(5, "Check Acquired Publication", {}), []);
  const filter = node(5, "Get Posts to Publish").parameters.filterString;
  for (const [stage, name, limit] of [
    [5, "Get Posts to Publish", 1],
    [3, "Get Posts", 100],
  ]) {
    const params = node(stage, name).parameters;
    assert.equal(params.limit, limit);
    assert.doesNotMatch(params.filterString, /(?:^|[&?])limit=/);
  }
  assert.match(filter, /approved_by=not\.is\.null/);
  assert.match(filter, /draft_revision=not\.is\.null/);
  const fields = node(5, "Await WordPress Publication").parameters.fieldsUi.fieldValues;
  assert.equal(fields.find((f) => f.fieldId === "status").fieldValue, "awaiting_publish");
  assert.equal(
    fields.some((f) => f.fieldId === "published_at"),
    false,
  );
});

for (const [stage, name] of [
  [6, web],
  [7, movie],
]) {
  test(
    "workflow " + stage + " authenticates, strips secrets and refuses manual side effects",
    () => {
      assert.deepEqual(run(stage, name, event(), {}, { ...options, mode: "manual" }), []);
      assert.throws(() => one(stage, name, {}, {}, options), /credentials/);
      const clean = one(stage, name, event(), {}, options);
      assert.ok(!JSON.stringify(clean).includes("fixture-only"));
      assert.equal(
        clean.source_url || clean.body.post.post_permalink,
        "https://example.com/sample-business-article/",
      );
      for (const change of [
        (x) => delete x.body.post.post_status,
        (x) => delete x.body.post.ID,
        (x) => (x.body.post.ID = "001"),
        (x) => (x.body.post_id = 1002),
        (x) => (x.body.post.ID = 1.5),
        (x) => (x.body.post.post_status = "pending"),
        (x) => (x.body.post.post_permalink = "https://example.com.invalid/post"),
        (x) => (x.headers["x-content-ops-secret"] = "wrong"),
      ]) {
        const sample = event();
        change(sample);
        assert.throws(() => one(stage, name, sample, {}, options));
      }
    },
  );
}

test("an accepted request without a provider ID stays in review", () => {
  const cases = [
    ["MAX", "Enforce MAX Text Limits", { max_text: "text" }, { message: { body: { mid: "abc" } } }],
    ["VK", "Enforce VK Text Limits", { vk_text: "text" }, { response: { post_id: 765 } }],
    [
      "Telegram",
      "Telegram Safe Caption",
      { caption: "text" },
      { ok: true, result: { message_id: 52 } },
    ],
    [
      "Threads",
      "Enforce Threads Text Limits",
      { threads_text: "text" },
      { publicUrl: "https://threads.net/@example/post/demo" },
    ],
  ];
  for (const [platform, source, message, positive] of cases) {
    const previous = {
      ["Check " + platform + " Claim"]: { delivery: { channel: platform.toLowerCase() } },
      [source]: message,
      "Threads: Create Post RETRY": [],
      "Threads: Create Post": { postSubmissionId: "s7" },
    };
    const check = (r) => one(6, "Assess " + platform + " Receipt", r, previous).receipt;
    assert.equal(check(positive).state, "confirmed");
    assert.equal(check({}).state, "review");
    for (const negative of [
      { error: true },
      { errorMessage: "timeout" },
      { statusCode: 503 },
      { status: ["published"] },
      { errors: { submission: "timeout" } },
      { data: { status_code: 503 } },
      { statusCode: 202 },
      { accepted: "false" },
      { rejected: 1 },
      { statusCode: 200, status_code: 503 },
      { success: false },
      { ok: false },
      { statusCode: "200" },
      { accepted: false },
      { result: { message_id: 84, status: "failed" } },
      { response: { post_id: 765, accepted: false } },
    ])
      assert.equal(check({ ...positive, ...negative }).state, "review");
    assert.equal(check({ ...positive, status: "pending" }).state, "review");
  }
});

test("a foreign render cannot replace an expected clip. Polling has an upper bound", () => {
  for (const n of [1, 2, 3]) {
    const key = "HeyGen " + n;
    const status = (id, state, index = 0) =>
      one(
        7,
        key + ": Parse Status",
        { id, status: state, video_url: "https://example.com/movie" },
        { [key + ": Store Video ID"]: { heygen_video_id: "ours" } },
        { index },
      );
    assert.throws(() => status("foreign", "completed"), /unrelated/);
    assert.throws(() => status("ours", "processing", 39), /budget/);
    assert.throws(() => status("ours", "other"), /Unexpected/);
    assert.equal(status("ours", "completed").heygen_status, "completed");
  }
});

test("the finalizer rejects contradictory identity, ambiguous links and unacknowledged state", () => {
  const { jobSnapshot, update } = cycle();
  for (const result of [
    { ...update.result, postSubmissionId: "not-this-request" },
    { ...update.result, data: { publicUrl: "https://youtu.be/other" } },
    { ...update.result, data: { status: "failed" } },
  ])
    assert.throws(() => reconcile(jobSnapshot, [{ ...update, result }]), /unique/);
  const updated = reconcile(jobSnapshot, [update, update]);
  assert.equal(updated.changes.length, 1);
  assert.throws(
    () =>
      one(
        7,
        "Merge Final Publication State",
        {},
        { "Collect 13 Final Publication Links": updated },
      ),
    /acknowledged/,
  );
});

test("failure and identity holds survive reloading a job, including nested errors", () => {
  const { jobSnapshot, update } = cycle();
  for (const [result, reason] of [
    [{ status: "pending", data: { ok: false } }, "failed"],
    [{ result: { status: "failed" } }, "failed"],
    [{ status: "published", errorMessage: "timeout" }, "failed"],
    [{ status: "new_provider_state" }, "review"],
    [{ status: ["published"] }, "review"],
    [{ postSubmissionId: "some-other-job" }, "identity_conflict"],
    [{ ...update.result, data: { publicUrl: "https://youtu.be/not_ours" } }, "ambiguous"],
  ]) {
    const changed = structuredClone(jobSnapshot);
    const slot = changed.publication_results.find((r) => r.submission_id === update.submission_id);
    slot.result = result;
    const held = reconcile(changed, []);
    assert.equal(held.remaining[0].reason, reason);
    assert.equal(reconcile(held, []).remaining[0].reason, reason);
    assert.throws(() => reconcile(held, [update]), /Manual/);
  }
});

test("duplicate submission and an unrelated persisted row cannot permit cleanup", () => {
  const { jobSnapshot, update } = cycle();
  const done = reconcile(jobSnapshot, [update]);
  const saved = structuredClone(done);
  saved.publication_results[0].submission_id = saved.publication_results[1].submission_id;
  assert.equal(reconcile(saved, []).confirmed_count, 11);
  const previous = { "Collect 13 Final Publication Links": done };
  assert.throws(() => one(7, "Merge Final Publication State", saved, previous), /acknowledged/);
  assert.equal(one(7, "Merge Final Publication State", done, previous).status, "published");
  saved.publication_results[1].branch = 8;
  assert.throws(() => reconcile(saved, []), /Unexpected/);
});

test("relative schedule labels use the same origin as the callback", () => {
  for (const name of ["Add Editorial Action Buttons", "Prepare Draft Edit Message"]) {
    const row = one(
      4,
      name,
      { id: 2, revision: 1, content: "test" },
      {
        "Parse Telegram Callback": { chat_id: 77, edit_message_id: 5 },
      },
    );
    const buttons = row.reply_markup.inline_keyboard.flat();
    for (const n of [1, 3]) {
      const button = buttons.find((x) => x.callback_data === "schedule_post:2:v1:" + n + "h");
      assert.match(button.text, new RegExp(n + " ч после нажатия"));
    }
  }
});

test("neither extra path segments nor a second video id prove publication", () => {
  const { jobSnapshot, update } = cycle();
  for (const publicUrl of [
    "https://www.youtube.com/watch?v=demo1&v=demo2",
    "https://www.youtube.com/watch?v=demo2&%76=demo1",
    "https://youtube.com/shorts/demo2/malformed/sub/path",
    "https://youtu.be/demo2?v=demo1",
  ])
    assert.throws(() => reconcile(jobSnapshot, [{ ...update, result: { publicUrl } }]), /unique/);
  for (const publicUrl of [
    "https://www.youtube.com/watch?feature=share&v=demo2",
    "https://youtu.be/demo2?feature=share",
  ])
    assert.equal(
      reconcile(jobSnapshot, [{ ...update, result: { publicUrl } }]).confirmed_count,
      13,
    );
});

test("a successful poll does not override a rejected or unrelated submission", () => {
  for (const platform of ["YouTube", "Instagram", "Threads", "TikTok"]) {
    for (const branch of [1, 2, 3]) {
      const step = platform + ": Publication Result — Set " + branch;
      const source = platform + ": Publish — Set " + branch;
      for (const rejected of [
        { status: "failed" },
        { status: "rejected" },
        { data: { ok: false } },
        { result: { postSubmissionId: "other" } },
        { accepted: false },
        { data: { status_code: 503 } },
        { errors: { submission: "timeout" } },
      ]) {
        const item = one(
          7,
          step,
          { status: "published", publicUrl: "https://youtube.com/shorts/test" },
          {
            [source]: { postSubmissionId: "ok", ...rejected },
          },
        );
        assert.equal(item.result.error, true);
      }
    }
  }
});

test("a saved slot cannot claim the opposite of its provider evidence", () => {
  const { jobSnapshot, update } = cycle();
  for (const patch of [
    { url: "https://example.com/other" },
    { post_id: "999" },
    { needs_review: true },
  ]) {
    const completed = reconcile(jobSnapshot, [update]);
    Object.assign(completed.publication_results[0], patch);
    assert.throws(() => reconcile(completed, []), /Conflicting snapshot/);
  }
});

test("a late permalink cannot override a partial or failed response", () => {
  const { jobSnapshot, update } = cycle();
  for (const fields of [
    { status_code: 202 },
    { statusCode: 201, status_code: 503 },
    { accepted: "no" },
    { data: { errors: { submission: "timeout" } } },
    { result: { status_code: 500 } },
  ]) {
    const event = { ...update, result: { ...update.result, ...fields } };
    assert.throws(() => reconcile(jobSnapshot, [event]), /unique/);
  }
  const empty = { ...update, result: { ...update.result, errors: [], data: { errors: {} } } };
  assert.equal(reconcile(jobSnapshot, [empty]).confirmed_count, 13);
});

test("conflicting IDs in the same text receipt require review", () => {
  for (const [channel, origin, payload] of [
    ["VK", "Enforce VK Text Limits", { response: { post_id: 20 }, post_id: 21 }],
    ["MAX", "Enforce MAX Text Limits", { message: { body: { mid: "a" } }, body: { mid: "b" } }],
    ["Telegram", "Telegram Safe Caption", { ok: true, result: { message_id: 24 }, message_id: 23 }],
    [
      "Threads",
      "Enforce Threads Text Limits",
      { publicUrl: "https://threads.net/@example/post/demo", data: { postSubmissionId: "other" } },
    ],
  ]) {
    const row = one(6, "Assess " + channel + " Receipt", payload, {
      ["Check " + channel + " Claim"]: { delivery: { channel: channel.toLowerCase() } },
      [origin]: {},
      "Threads: Create Post RETRY": [],
      "Threads: Create Post": { postSubmissionId: "original" },
    });
    assert.equal(row.receipt.state, "review");
  }
});


test("Threads checks both link names and submission IDs at each supported level", () => {
  const primary = { publicUrl: "https://threads.net/@example/post/demo1" };
  const previous = {
    "Check Threads Claim": { delivery: { channel: "threads" } },
    "Threads: Create Post RETRY": [],
    "Threads: Create Post": { postSubmissionId: "original" },
    "Enforce Threads Text Limits": { threads_text: "text" },
  };
  const check = row => one(6, "Assess Threads Receipt", row, previous).receipt.state;
  for (const layer of ["data","result","response","body","message"]) {
    for (const field of [{url:"https://threads.net/@example/post/demo2"}, {postSubmissionId:"other"}]) {
      assert.equal(check({...primary, [layer]:field}),"review");
    }
    assert.equal(check({...primary, [layer]:{url:primary.publicUrl,postSubmissionId:"original"}}),"confirmed");
  }
});
