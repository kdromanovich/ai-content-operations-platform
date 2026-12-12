# Data contracts

This document describes the logical contracts visible in the workflows. It is not a complete Supabase migration and contains no production schema or records.

## Supabase tables

| Table | Minimum purpose |
| --- | --- |
| `system_settings` | Key/value operational configuration |
| `content_sources` | Active Telegram and website source registry |
| `content_themes` | Current topic, title, and keyword filters |
| `source_content` | Normalized source items used for curation |
| `knowledge_base` | Writing-style examples used by the drafting agent |
| `drafts` | Generated and edited drafts plus Telegram message state |
| `publications` | Publication queue, processing state, errors, and URLs |
| `n8n_chat_histories` | Previous topic selections used for deduplication |
| `system_monitoring` | Operational success/failure events |
| `video_jobs` | Video idempotency key, status, and final platform links |

## System settings referenced by the workflows

```text
admin_chat_id
ai_prompt_ideas_selector
ai_prompt_post_generator
days_before_ideas
default_channel_name
publishing_channel_chat_id
publishing_channel_identifier
publishing_channel_name
supabase_url
```

Store secrets in n8n Credentials or protected instance variables, not in `system_settings` rows that ordinary workflow users can read.

## Normalized source item

```json
{
  "platform": "telegram",
  "external_id": "source-post-123",
  "content": "A safe example source item.",
  "external_url": "https://example.com/source-post-123",
  "media_urls": [],
  "views_count": 0,
  "likes_count": 0,
  "published_at": "2026-09-01T08:00:00Z",
  "parsed_at": "2026-09-01T08:05:00Z"
}
```

## WordPress publication webhook

```json
{
  "secret": "SET_AT_RUNTIME",
  "post": {
    "ID": 1001,
    "post_title": "Three ways to improve cash-flow visibility",
    "post_content": "<p>Demonstration content.</p>",
    "post_status": "publish",
    "post_permalink": "https://example.com/sample-business-article/"
  },
  "post_thumbnail": "https://example.com/wp-content/uploads/sample-business-cover.jpg"
}
```

## Video-job state

```json
{
  "post_id": "sample-post-1001",
  "status": "processing",
  "received_at": "2026-09-01T09:00:00Z",
  "result_links": [],
  "error": null
}
```

Recommended status values:

```text
accepted → processing → generated → publishing → published
                              ↘ failed
accepted → skipped_duplicate
```

## Video link reconciliation (workflow 07)

The finalizer expects 5 + 4 + 4 destinations. A slot needs one matching row, a link on the expected platform and no reported error or unfinished status. The summary counts link evidence only. It does not verify remote availability. Media URLs alone are insufficient.

Supabase receives the computed status and the per-slot `publication_results` list. Missing or ambiguous evidence leaves `publishing` with `needs_review` flags. Check provider dashboards before retrying. This change does not schedule retries or handle a branch that stops before the merge. Set `VK_GROUP_ID` and `VIDEO_REPORT_CHAT_IDS` before activation. Check provider status and permalink formats against your own responses. Unknown formats fail closed. Set a retention policy on the working directory for pending renders.

### Reconcile late evidence

Export one job with `post_id` and `publication_results` into a protected local file. Run `node scripts/reconcile-publications.mjs job.json` to list the remaining slots. A `poll` slot has a submission ID that can be checked with the provider. Save verified updates as an array such as the one below.

```json
[{"post_id":"test-1","branch":2,"platform":"youtube","submission_id":"remote-123","result":{"status":"published","publicUrl":"https://youtube.com/shorts/v2"}}]
```

Run `node scripts/reconcile-publications.mjs job.json events.json > proposal.json`. The command reuses the workflow finalizer and prints a proposed snapshot, the accepted changes and outstanding slots. It performs no writes to Supabase or the platforms. Check `changes` against the current database row and use a version check on `updated_at` before applying updates to shared data. Keep raw provider responses out of source control.

The tool rejects unknown or conflicting IDs, ambiguous evidence and attempts to replace an existing link. A repeated identical confirmation has no additional effect. Explicit failures require review. A job that stops before the final merge needs operator recovery from the original execution.

## Configuration placeholders

Values beginning with `YOUR_` or `SELECT_` are configuration markers. They are not real IDs and must be replaced before enabling external actions.
