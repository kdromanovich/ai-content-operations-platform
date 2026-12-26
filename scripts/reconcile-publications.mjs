// Reuse the exact finalizer shipped inside the current n8n workflow.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const workflow = JSON.parse(
  readFileSync(new URL("../workflows/07-ai-video-production-distribution.json", import.meta.url)),
);
const body = workflow.nodes.find((n) => n.name === "Collect 13 Final Publication Links").parameters
  .jsCode;
const finalize = new Function("$input", "$", body);

export function summarize(post_id, rows) {
  if (
    !["number", "string"].includes(typeof post_id) ||
    !String(post_id).trim() ||
    !Array.isArray(rows)
  )
    throw Error("Missing job or publication_results");
  for (const row of rows) {
    if (
      !row ||
      ![1, 2, 3].includes(row.branch) ||
      !["youtube", "instagram", "tiktok", "threads", "vk"].includes(row.platform) ||
      (row.platform === "vk" && row.branch !== 1)
    )
      throw Error("Unexpected evidence slot");
  }
  const sets = [1, 2, 3].map((branch) => ({
    json: { branch, publication_results: rows.filter((r) => r.branch === branch) },
  }));
  return finalize({ all: () => sets }, () => ({ first: () => ({ json: { post_id } }) }))[0].json;
}

export function reconcile(job, updates) {
  let next = summarize(job.post_id, job.publication_results);
  // Snapshot fields are derived. Never use them to override the original
  // evidence, or promote an operator hold to a successful confirmation.
  for (const saved of job.publication_results) {
    const actual = next.publication_results.find(
      (r) => r.branch === saved.branch && r.platform === saved.platform,
    );
    if (
      Object.hasOwn(saved, "post_id") &&
      (!["number", "string"].includes(typeof saved.post_id) ||
        String(saved.post_id) !== String(job.post_id))
    )
      throw Error("Conflicting snapshot post ID");
    if (
      !actual.needs_review &&
      ((Object.hasOwn(saved, "url") && saved.url !== actual.url) ||
        (Object.hasOwn(saved, "needs_review") && saved.needs_review !== false))
    )
      throw Error("Conflicting snapshot evidence");
  }
  if (!Array.isArray(updates)) throw Error("Expected an array of updates");
  const log = [];
  for (const e of updates) {
    const row = next.publication_results.find(
      (r) => r.branch === e.branch && r.platform === e.platform,
    );
    if (
      !row ||
      !["number", "string"].includes(typeof e.post_id) ||
      String(e.post_id) !== String(job.post_id) ||
      !e.submission_id ||
      e.submission_id !== row.submission_id
    )
      throw Error("Mismatched job, destination or submission");
    if (row.reason && row.reason !== "poll")
      throw Error("Manual verification required for " + row.reason);
    const proposal = { ...row, result: e.result };
    const candidate = summarize(
      job.post_id,
      next.publication_results.map((r) => (r === row ? proposal : r)),
    );
    const slot = candidate.publication_results.find(
      (r) => r.branch === e.branch && r.platform === e.platform,
    );
    if (!row.needs_review) {
      if (slot.url === row.url && !slot.needs_review) continue;
      throw Error("Conflicting update to confirmed post");
    }
    if (slot.needs_review) throw Error("No unique permalink in update");
    log.push({
      branch: e.branch,
      platform: e.platform,
      submission_id: row.submission_id,
      before: row.reason,
      after: "confirmed",
    });
    next = candidate;
  }
  return {
    ...next,
    changes: log,
    remaining: next.publication_results
      .filter((r) => r.needs_review)
      .map(({ branch, platform, submission_id, reason }) => ({
        branch,
        platform,
        submission_id,
        reason,
      })),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [job, events] = process.argv.slice(2);
  if (!job) throw Error("Usage: node scripts/reconcile-publications.mjs JOB.json [UPDATES.json]");
  const read = (path) => JSON.parse(readFileSync(path, "utf8"));
  console.log(JSON.stringify(reconcile(read(job), events ? read(events) : []), null, 2));
}
