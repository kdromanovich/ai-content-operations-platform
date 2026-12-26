# Data contracts

[Architecture](ARCHITECTURE.md) · [SQL functions](../sql/coordination.sql) · [Permissions example](../sql/grants.example.sql) · [Disposable fixture](../tests/coordination.sql)

## Database prerequisites

The migration adds coordination to compatible Supabase application tables. The test fixture supplies only the columns needed for the SQL tests. The exports also use source settings, editorial metadata and media fields. Read the actual mappings in the inactive exports before migrating an existing installation. Check conflicting keys and existing rows first. The SQL is intended to run once.

| Application table | Required behavior |
|---|---|
| `system_settings` | `setting_key` and `setting_value`. Store `admin_chat_id` as the positive numeric ID of the permitted editor in a private conversation. |
| `content_sources` and `content_themes` | Source registry, current focus and filters for discovery. |
| `knowledge_base` | Writing examples unique by `(platform, external_url)`. |
| `source_content` | Registered items use `(source_id, external_id)`. Standalone RSS rows use a null `source_id`, platform `website` and a distinct external URL. |
| `n8n_chat_histories` and `system_monitoring` | Prior selections and operational events. |
| `drafts` | Numeric primary key, text, Telegram message ID and revision. The migration initializes revision 1. |
| `publications` | Content, scheduling and status fields, source, external ID, media URLs, errors and publication time. The migration adds editor ID, approval time and draft revision. |
| `video_jobs` | Text `post_id`, `title`, `source_url`, `status`, `updated_at` and JSONB `publication_results`. One row per CMS post. |

Nonsecret setting names referenced by these exports include `admin_chat_id`, `ai_prompt_ideas_selector`, `ai_prompt_post_generator`, `days_before_ideas`, `default_channel_name`, `publishing_channel_chat_id`, `publishing_channel_identifier`, `publishing_channel_name` and `supabase_url`. Only administrators should control endpoint settings. Workflow 02 also references the installation-specific `cleanup_old_posts` procedure. Supply a reviewed retention policy or disconnect that node before running the workflow. The migration does not remove old content.

## Intake and approval

* [Archive record](../sample-data/source-post.json) and [digest positions](../sample-data/topic-digest.expected.json) are synthetic. `content_store_rss` accepts four distinct items as one array. Exact retries return the same IDs. A changed title or body under a reused URL aborts the group. The workflow matches returned rows by URL. The hash in `external_id` is not the RSS identity.
* `content_edit` locks the identified draft and checks the displayed revision and original Telegram message ID. An approved revision is frozen. `content_queue` independently checks the editor ID, copies the locked text and records one decision per draft and revision. A duplicate yields no second row.
* `content_claim_publication` changes a single approved pending or due scheduled row to `processing`. Workflow 05 stores the pending WordPress ID and changes the state to `awaiting_publish` on attachment success. There is no timeout that automatically creates another pending post.

## WordPress publication webhook

Send the runtime secret in `X-Content-Ops-Secret`. The compatibility path accepts a body secret only when the header is absent. Fixtures contain a placeholder. Never put an actual secret in a tracked file. Production webhook execution requires a positive safe integer ID or its canonical digit string, a nonempty title and body, the literal status `publish` and a permalink on the configured origin. The text branch also requires a same-origin thumbnail. Manual and test executions return before processing external deliveries.

Use the [text](../sample-data/wordpress-webhook.json) and [video](../sample-data/video-webhook.json) payloads as a matched pair. The normalized text envelope omits the secret. The CMS ID must already belong to an approved `awaiting_publish` or `published` article. Either webhook may arrive first. An existing record in the other branch must agree on title and permalink. A duplicate text envelope with changed content is rejected. The video reservation compares title and URL. Updating an article in place requires an explicit review.

## Text acknowledgements

`content_accept_wp` persists the normalized envelope in `content_text_posts`, confirms the article and inserts four `content_deliveries` rows in one transaction. Each channel uses a separate state and token. `content_delivery_events` preserves transitions and operator notes.

```mermaid
stateDiagram-v2
  [*] --> ready
  ready --> sending: content_start
  sending --> confirmed: provider receipt
  sending --> review: uncertain response
  review --> ready: verified non-delivery
  sending --> ready: operator verified non-delivery
  confirmed --> [*]
```

`content_finish` checks the current token and records a confirmed provider ID or a review result. A byte-for-byte repeat of the receipt has no further effect. Conflicting evidence or a token from a previous attempt fails. The publication record is written in the same transaction as confirmation. The Threads retry route requires an explicit invalid-text rejection with no submission ID.

To recover an interrupted channel, compare its attempt, token and execution data with the provider's records. If the channel is still `sending` and the provider confirms a write, record the verified receipt using the same token. If absence is proven, an operator can use `content_reopen` with the current token and a reason, then replay the same webhook. A confirmed remote write found after `review` requires manual reconciliation. Never reopen an uncertain or successful delivery. The sample workflow role cannot invoke `content_reopen`.

### Shared status rules

[The same receipt function](../scripts/receipt-status.mjs) is embedded in 18 Code nodes because the standalone exports run without repository imports. It checks recognized top-level and nested response objects. A non-empty `errors` container, negative flag or failure code overrides an ID. Both `status_code` and `statusCode` are checked. HTTP 202 alone is pending. Missing evidence cannot confirm delivery. Unknown provider shapes require a new fixture and a reviewed mapping.

After changing this function, run `node scripts/sync-receipts.mjs --write`, inspect both JSON diffs and run `node scripts/sync-receipts.mjs` to verify parity. The script changes the exports on disk only with `--write`.

## Video link reconciliation (workflow 07)

`content_video_claim` inserts a `processing` job only once. Each returned receipt is trimmed to the fields required by the workflow and saved using `content_save_slot` while the job is open. A slot is identified by `(post_id, branch, platform)`. Repeating identical JSONB evidence is safe. A changed receipt must be reviewed. The destinations are YouTube, Instagram, TikTok and Threads in each set, plus VK in set 1.

The finalizer requires one distinct platform permalink per slot and refuses conflicting IDs, duplicate links, duplicate submissions, errors or unfinished status. A valid link is evidence of the provider response. Audience access is outside this test. A missing confirmation yields `publishing` with `needs_review` flags. Thirteen confirmations yield `published`. The workflow compares the stored snapshot with its intended result before permitting file cleanup.

### Reconcile late evidence

1. If the workflow stopped before the merge, inspect the receipts already saved in `content_video_slots`. For example, this read-only query collects them for the synthetic post.

   ```sql
   SELECT post_id, jsonb_agg(evidence ORDER BY branch, platform) AS publication_results
   FROM public.content_video_slots
   WHERE post_id = '1001'
   GROUP BY post_id;
   ```

   Check missing branches in n8n and provider dashboards. The absence of a saved response does not rule out a remote write. If a final snapshot exists, use the current `video_jobs` row instead.

2. Export one job with `post_id` and `publication_results` to a protected local file. Run `node scripts/reconcile-publications.mjs job.json`. A `poll` slot has a submission ID that can be checked. A failure or contradiction stays on hold. The original provider evidence is authoritative. A saved post ID from another job, a conflicting summary URL or an unresolved manual flag cannot promote a slot to confirmed. Collect independently verified confirmations into an array.

   ```json
   [{"post_id":"1001","branch":2,"platform":"youtube","submission_id":"YouTube-2","result":{"status":"published","publicUrl":"https://youtube.com/shorts/demo2"}}]
   ```

3. Run `node scripts/reconcile-publications.mjs job.json events.json > proposal.json`. The CLI validates the job, slot and submission, ignores an identical repeat and rejects replacement of an existing confirmation. It prints a proposal. It never contacts a provider, changes the database or deletes files.

4. Review `changes` and `remaining`. Compare with the current job under a lock or use the original `updated_at` in a conditional update. If that version changed, re-read and verify the job. Applying a proposal, closing an interrupted job and cleaning retained files are operator responsibilities.

All provider IDs, links, timestamps and messages in the demo are fictional. Keep real provider responses and working files out of source control.
