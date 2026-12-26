// This function also runs inside n8n Code nodes, where local imports are unavailable.
// Keep it self-contained. A null result still requires a platform ID or a permalink.
export function receiptStatus(row) {
  if (row == null) return null;
  if (typeof row !== "object" || Array.isArray(row)) return "review";
  const errors = row.errors;
  const hasErrors = errors != null &&
    (typeof errors !== "object" || Object.keys(errors).length > 0);
  if (row.error || row.errorMessage || row.error_message || hasErrors ||
      row.accepted === false || row.rejected === true ||
      row.success === false || row.ok === false) return "failed";
  if ([row.accepted, row.success, row.ok].some(v => v != null && v !== true) ||
      (row.rejected != null && row.rejected !== false)) return "review";

  const codes = [row.statusCode, row.status_code].filter(v => v != null);
  if (codes.some(v => !Number.isInteger(v) || v < 200 || v >= 300)) return "failed";
  if (new Set(codes).size > 1) return "review";
  if (row.status != null && !["number", "string"].includes(typeof row.status)) return "review";
  const state = String(row.status ?? "").trim().toLowerCase();
  if (["failed", "error", "rejected", "canceled", "cancelled"].includes(state)) return "failed";
  if (["pending", "queued", "processing", "accepted", "submitted", "in_progress", "202"].includes(state)) return "poll";
  if (state && !["published", "posted", "sent", "success", "succeeded", "completed", "complete", "done", "ok", "200", "201"].includes(state)) return "review";
  return codes.includes(202) ? "poll" : null;
}
