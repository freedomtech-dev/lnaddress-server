/**
 * Tiny HTML helpers for the admin page. No template engine, no JSX build step,
 * and no inline script or style — everything the page needs is served from
 * /admin/admin.css and /admin/admin.js so the strict CSP holds.
 */

export function escapeHtml(value: unknown): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="/admin/admin.css">
</head>
<body>
<main class="wrap">
${body}
</main>
<script src="/admin/admin.js" defer></script>
</body>
</html>`;
}

export function notice(kind: "error" | "warn" | "ok", message: string): string {
  return `<p class="notice ${kind}">${escapeHtml(message)}</p>`;
}

/** A labelled, copyable code block. */
export function codeBlock(id: string, label: string, content: string): string {
  return `<section class="block">
  <div class="block-head">
    <h3>${escapeHtml(label)}</h3>
    <button type="button" class="copy" data-copy-target="${escapeHtml(id)}">Copy</button>
  </div>
  <pre id="${escapeHtml(id)}"><code>${escapeHtml(content)}</code></pre>
</section>`;
}
