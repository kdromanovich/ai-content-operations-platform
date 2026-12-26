# AI Content Operations Platform

[Русская версия](README_RU.md) · [Replay output](docs/demo.txt) · [Workflow map](docs/ARCHITECTURE.md) · [Database contracts](docs/DATA_CONTRACTS.md) · [Setup](docs/SETUP.md)

Seven n8n workflows take an article from source collection to editorial review, WordPress and distribution. The tricky part is knowing what actually happened. A CMS draft may still be waiting for approval. A video provider may have accepted a submission without returning its link. Repeating either write blindly could publish a second copy.

## Follow one article offline

Run this command from the checkout with Node.js 22 or newer. It needs no accounts, packages or network access.

```bash
node scripts/run-cycle.mjs
```

```text
01  Source archive     3 posts, 3 pages. Stop on repeated cursor.
02  Website            4 input records, 3 unique writes prepared.
03  Topic selection    4 RSS + 3 database. Choose generate_post:1.
04  Editorial          Editor chose draft 1, revision 2.
05  WordPress          Overdue job 1 selected. Pending article cannot fan out.
06  Text delivery      WordPress publish accepted. Telegram confirmed, duplicate stopped.
07  Video receipts     12/13 publishing. Waiting for YouTube-2.
    Late response      13/13 published. Two deliveries, 1 change.
    Evidence           13 links received. Audience access unverified.
```

The [replay](scripts/run-cycle.mjs) runs selected JavaScript directly from all seven exports. It supplies synthetic trigger events, database rows, model output and provider receipts. The stages illustrate the main handoffs. The replay skips media creation, network calls, n8n scheduling and expression evaluation. SQL and concurrent approvals have a [separate PostgreSQL test](#verification).

## Where a publication can stop

```mermaid
flowchart TD
  A["01 · Writing examples"] --> D["04 · Editor reviews draft v2"]
  B["02 · Source articles"] --> C["03 · Validate topic IDs"]
  C --> D
  D -->|Approved revision| E["05 · Claim due job"]
  E --> F["WordPress pending"]
  F -->|Publish event| G["06 · Four text destinations"]
  F -->|Publish event| H["07 · Three video sets"]
  G --> I["Separate receipts or manual review"]
  H --> J["12 / 13 · Keep working files"]
  J -->|Matching late receipt| K["13 / 13 · Eligible for cleanup"]
```

- **Intake and selection.** An overlapping archive page cannot advance the same cursor twice. Website writes use source and external ID. Database topic IDs must come from the supplied candidates. A repeated four-story RSS batch reuses the original IDs. Changed text under a reused URL aborts the entire batch. The digest requires seven distinct records.
- **Approval and CMS.** Only the configured editor in a private chat can choose a revision. PostgreSQL serializes edits and approval. A due job is claimed conditionally. Creating a pending WordPress article leaves the job in `awaiting_publish`.
- **Text.** A matching publication webhook confirms the CMS article. Each of four destinations claims its own record. Replaying the same event can pick up unstarted work. An ambiguous write needs a provider check before any retry.
- **Video.** A single database claim precedes generation. Each received result is stored before the branch merge. A platform ID, a submission ID and a public link are different kinds of evidence. The finalizer checks links and flags contradictions. It cannot verify audience access.

## Inspect the late response

Choose a new output directory. The reconciler reads the saved job, applies two copies of the same response and prints a proposed snapshot. No database update or remote request occurs.

```bash
node scripts/run-cycle.mjs --save demo-run
node scripts/reconcile-publications.mjs demo-run/waiting.json
node scripts/reconcile-publications.mjs demo-run/waiting.json demo-run/updates.json
```

The first result has one unresolved slot. The second has one transition and no remaining slots. A different job, submission or conflicting link is rejected. [Evidence rules and recovery](docs/DATA_CONTRACTS.md#video-link-reconciliation-workflow-07).

## Verification

```bash
python3 scripts/validate_workflows.py
python3 -m unittest discover -s tests -v
node scripts/check-code-syntax.mjs
node scripts/sync-receipts.mjs
node --test tests/test-cycle.mjs
node scripts/test-publication-status.mjs --demo
```

The [database replay](tests/database-cycle.mjs) follows a source ID from an actual insert through the digest, edited draft, approval and reservation. It uses a fictional CMS ID, reconnects after each SQL statement, then recovers 13 response records with only 12 links. Two identical late events propose one change. The stored job remains pending operator review.

For the SQL test, use a fresh disposable PostgreSQL 16+ **cluster** on loopback with `psql`, an empty database and a test user allowed to create a temporary role. Supply `PGPORT`, `PGDATABASE`, `PGUSER` and authentication for that cluster. The test creates tables and a role and intentionally leaves them for inspection. [CI](.github/workflows/validate.yml) uses a disposable container.

```bash
PGHOST=127.0.0.1 CONTENT_TEST_DB=disposable bash scripts/test-coordination.sh
```

## Live integration boundary

Workflow 02 resolves relative HTML, RSS and Atom links against the configured fetch address. It accepts HTTP(S) links with ASCII hostnames or dotted IPv4 addresses and drops fragments before deduplication. Set the final page or feed address because the parser ignores base tags and redirect destinations.

The [exports](workflows/) are inactive. The original environment used self-hosted n8n 2.17.5. A real installation needs its own schema, credentials, account selections, enabled nodes, webhooks, writable storage and FFmpeg. Some providers charge for use. Follow the [setup notes](docs/SETUP.md) in an isolated environment. Manual triggers in the first five workflows can call external services once configured. Use the Node replay for a safe walkthrough.

[MIT](LICENSE)
