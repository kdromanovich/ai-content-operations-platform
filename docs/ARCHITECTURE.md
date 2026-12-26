# From a source article to delivery evidence

[Offline run](../README.md#follow-one-article-offline) · [Data contracts](DATA_CONTRACTS.md) · [Setup](SETUP.md)

## The seven workflows

| Export | Input and output | Boundary |
|---|---|---|
| [01 · Archive](../workflows/01-telegram-source-ingestion.json) | Public Telegram archive pages become writing examples in `knowledge_base`. | Record IDs, page limits and the moving cursor guard against overlapping pages. |
| [02 · Sources](../workflows/02-web-source-ingestion.json) | A scheduled or manual run reads the source registry, fetches Telegram or website content and prepares rows in `source_content`. | Source ID and external ID identify a record. Review the site's separate retention procedure before enabling cleanup. |
| [03 · Digest](../workflows/03-ai-topic-curation.json) | Curation selects four RSS stories and three existing items, then prepares seven options for the editor. | The database shortlist is checked against the actual input rows. The RSS step can fill gaps from feed items. A changed story at a previously stored RSS URL requires review. |
| [04 · Editor](../workflows/04-telegram-editorial-assistant.json) | The configured editor can generate a draft, reply with edits, approve now or schedule a version. | Editing and queueing lock the same draft. The video help button explains the publication prerequisite. It cannot start a paid render. |
| [05 · CMS](../workflows/05-wordpress-publishing-pipeline.json) | A due job is reserved, formatted and submitted to WordPress as pending. An image is prepared and attached. | Only a matching publish event can confirm the article. Check WordPress before restarting a stalled job. |
| [06 · Text](../workflows/06-multichannel-text-distribution.json) | A published article with a thumbnail can be adapted for Telegram, VK, MAX and Threads. | Each destination owns a reservation and receipt. An uncertain outcome holds that destination for review. |
| [07 · Video](../workflows/07-ai-video-production-distribution.json) | A published article can start three script, render and distribution branches. | One job per CMS ID. Store each received result before the merge. Count unique, platform-specific permalinks. |

## Approval and dispatch

```mermaid
sequenceDiagram
    participant E as Editor
    participant W as Workflows 04 and 05
    participant P as PostgreSQL
    participant C as WordPress
    E->>W: Edit version 1
    W->>P: content_edit with original message ID
    P-->>W: Version 2
    E->>W: Approve version 2
    W->>P: content_queue with editor ID and schedule
    P-->>W: One publication, or no row on replay
    W->>P: content_claim_publication when due
    P-->>W: Only one caller gets the job
    W->>C: Create pending article and attach image
    W->>P: Save CMS ID and awaiting_publish
    C-->>P: Publish event via workflow 06
    P-->>P: Confirm article and register four channels
```

The immediate sub-workflow call and the schedule can overlap. Both must acquire a due, approved job. The query selects the oldest eligible row. A failed lookup or empty conditional update supplies no permission to create an article. Older unapproved queue rows require separate migration.

Two webhook consumers can receive the same WordPress event in either order. Each authenticates the sender, validates an HTTPS permalink at the configured origin and requires a published status. They serialize on the approved CMS row and check the title and URL against a previous delivery to the other branch. Only workflow 06 updates the CMS status and registers text channels. If only 07 arrives, the video reservation can exist while the CMS record still awaits the text webhook. A mismatched or early webhook needs investigation and replay.

## Failure and recovery

| Failure point | What survives | Operator action |
|---|---|---|
| Uncertain response during WordPress creation or media handling | The row may remain `processing`. A handled attachment failure records `failed` and the pending article ID. | Match the article using the workflow execution and CMS records. Restore the correct state before submitting any more work. |
| A text branch stops before reservation | Other channels keep their own states. | Replay the same normalized publication. Only `ready` destinations can reserve. |
| A text provider may have committed a write | The branch remains `sending` or enters `review`. | Verify remote evidence, keep the attempt token and follow the [receipt procedure](DATA_CONTRACTS.md#text-acknowledgements). |
| A video branch stops before merging | The job stays `processing`. Received slot rows remain in `content_video_slots`. Unreturned provider IDs may exist only in n8n execution data. | Check stored evidence, execution data and provider dashboards before resuming. There is no automatic regeneration. |
| One of 13 links is late | A `publishing` snapshot keeps each receipt. The cleanup step retains the working files. | [Reconcile the late receipt](DATA_CONTRACTS.md#reconcile-late-evidence) and review the proposed update. |

The video workflow checks the expected render ID, bounds polling, and applies duration and size checks with FFmpeg. It distributes three videos to four platforms plus one VK post. Only an acknowledged snapshot with all 13 confirmations allows the normal cleanup path. A late local reconciliation does not run cleanup. Monitor reserved disk space and define a retention period for failed and pending jobs.

## Verification boundary

[The replay](../scripts/run-cycle.mjs) executes selected synchronous Code nodes against synthetic events. It substitutes model, trigger, database and provider responses. [SQL tests](../tests/coordination.sql) exercise the real transaction functions. The [database cycle](../tests/database-cycle.mjs) connects Code-node outputs from 02–07 to those functions under the workflow role. It forwards a subset of source fields, supplies draft and CMS fixtures, and uses SQL in place of PostgREST. It checks one text destination and reloads all 13 video results from new connections. These checks do not interpret the entire n8n graph. Import the inactive exports into an isolated instance before evaluating expressions, credential setup, provider behavior and file permissions. The media paths assume a persistent shared `/files` volume with access limited to trusted workers.
