// Execute trusted synchronous Code nodes from this checkout against in-memory items.
// This is a fixture adapter. It does not run the n8n engine or any provider node.
import { readFileSync } from "node:fs";

export function readFixture(file) {
  return JSON.parse(readFileSync(new URL("../" + file, import.meta.url), "utf8"));
}

const workflows = readFixture("workflow-manifest.json").workflows.map((entry) =>
  readFixture(entry.file),
);

export function node(stage, name) {
  const found = workflows[stage - 1].nodes.find((n) => n.name === name);
  if (!found) throw Error("No node " + stage + "/" + name);
  return found;
}

function items(rows) {
  const values = (Array.isArray(rows) ? rows : [rows]).map((json) => ({ json }));
  return {
    all: () => values,
    first: () => values[0],
    item: values[0],
    isExecuted: values.length > 0,
  };
}

export function run(stage, name, input, upstream = {}, options = {}) {
  const fn = new Function(
    "$input",
    "$json",
    "$",
    "$execution",
    "$vars",
    "$now",
    "$runIndex",
    node(stage, name).parameters.jsCode,
  );
  const data = items(input);
  const named = (key) => {
    if (!Object.hasOwn(upstream, key)) throw Error("Missing fixture for " + key);
    return items(upstream[key]);
  };
  const result = fn(
    data,
    data.item?.json,
    named,
    { mode: options.mode || "production" },
    options.vars || {},
    options.now || {},
    options.index || 0,
  );
  return (Array.isArray(result) ? result : [result]).map((item) => item.json);
}

export function one(...args) {
  const rows = run(...args);
  if (rows.length !== 1) throw Error("Expected one output for " + args[1]);
  return rows[0];
}
