// Exported n8n workflows must contain their own copy of the receipt predicate.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { receiptStatus } from "./receipt-status.mjs";
import { readFixture } from "./nodes.mjs";

const write = process.argv[2] === "--write";
const marker = "// End shared receipt status";
const source = receiptStatus.toString() + "\n" + marker;
let total = 0;
for (const index of [5, 6]) {
  const file = readFixture("workflow-manifest.json").workflows[index].file;
  const path = new URL("../" + file, import.meta.url);
  const workflow = JSON.parse(readFileSync(path, "utf8"));
  let changed = false;
  for (const node of workflow.nodes) {
    if (
      !/^(Assess .+ Receipt|Collect 13 Final Publication Links|.+: Publication Result — Set [123])$/.test(
        node.name,
      )
    )
      continue;
    const code = node.parameters.jsCode;
    const start = code.indexOf("function receiptStatus(");
    const end = code.indexOf(marker);
    assert.ok(start >= 0 && end > start, node.name);
    ++total;
    if (code.slice(start, end + marker.length) === source) continue;
    if (!write)
      throw Error(
        "Stale predicate in " + node.name + ". Run node scripts/sync-receipts.mjs --write",
      );
    node.parameters.jsCode = code.slice(0, start) + source + code.slice(end + marker.length);
    changed = true;
  }
  if (changed) writeFileSync(path, JSON.stringify(workflow, null, 2) + "\n");
}
assert.equal(total, 18);
console.log("PASS shared receipt predicate in all " + total + " exported nodes");
