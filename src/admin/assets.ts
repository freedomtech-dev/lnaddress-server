/** Static assets for the admin page, served same-origin to satisfy the CSP. */

export const ADMIN_CSS = `:root {
  color-scheme: light dark;
  --bg: #fbfaf8;
  --fg: #1d1c1a;
  --muted: #6b6862;
  --line: #dedad2;
  --card: #ffffff;
  --accent: #b45309;
  --error-bg: #fdecec;
  --error-fg: #8c1d18;
  --warn-bg: #fdf5e3;
  --warn-fg: #7a5310;
  --ok-bg: #ecf7ee;
  --ok-fg: #1c5c2c;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #16151a;
    --fg: #ececef;
    --muted: #a09da8;
    --line: #34313b;
    --card: #1e1d23;
    --accent: #f0a04b;
    --error-bg: #3a1f1e;
    --error-fg: #f6b8b3;
    --warn-bg: #3a301a;
    --warn-fg: #f2cf8a;
    --ok-bg: #1c2f21;
    --ok-fg: #a6e0b6;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--fg);
  font: 15px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}
.wrap { max-width: 780px; margin: 0 auto; padding: 40px 20px 72px; }
h1 { font-size: 22px; margin: 0 0 4px; letter-spacing: -0.01em; }
h2 { font-size: 17px; margin: 32px 0 10px; }
h3 { font-size: 13px; margin: 0; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
p { margin: 0 0 12px; }
.sub { color: var(--muted); margin-bottom: 24px; }
form { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 20px; }
label { display: block; font-weight: 600; margin: 16px 0 6px; font-size: 14px; }
label:first-of-type { margin-top: 0; }
.hint { color: var(--muted); font-size: 13px; font-weight: 400; margin: 2px 0 0; }
input, textarea {
  width: 100%; padding: 9px 11px; border: 1px solid var(--line); border-radius: 7px;
  background: var(--bg); color: var(--fg); font-size: 14px; font-family: inherit;
}
textarea { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; min-height: 88px; resize: vertical; }
input:focus, textarea:focus { outline: 2px solid var(--accent); outline-offset: 1px; }
button {
  margin-top: 20px; padding: 9px 18px; border: 0; border-radius: 7px;
  background: var(--accent); color: #fff; font-size: 14px; font-weight: 600; cursor: pointer;
}
button.copy { margin: 0; padding: 4px 10px; font-size: 12px; background: transparent; color: var(--accent); border: 1px solid var(--line); }
.block { margin: 18px 0; }
.block-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
pre {
  margin: 0; padding: 14px; overflow-x: auto; background: var(--card);
  border: 1px solid var(--line); border-radius: 8px;
  font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
code { white-space: pre; }
.notice { padding: 11px 14px; border-radius: 8px; font-size: 14px; }
.notice.error { background: var(--error-bg); color: var(--error-fg); }
.notice.warn { background: var(--warn-bg); color: var(--warn-fg); }
.notice.ok { background: var(--ok-bg); color: var(--ok-fg); }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); }
th { font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
td.path { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; }
a { color: var(--accent); }
.topbar { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
.topbar form { background: none; border: 0; padding: 0; }
.topbar button { margin: 0; background: transparent; color: var(--muted); border: 1px solid var(--line); }
form + h2 { margin-top: 40px; }
table.checks td:first-child { width: 28px; font-weight: 700; }
table.checks tr.ok td:first-child { color: var(--ok-fg); }
table.checks tr.fail td:first-child, table.checks tr.fail td:last-child { color: var(--error-fg); }
table.checks td:last-child { word-break: break-word; }
button.destructive { background: var(--error-fg); }
.corner {
  position: fixed; bottom: 18px; z-index: 10; padding: 9px 16px; border-radius: 999px;
  border: 1px solid var(--line); background: var(--card); color: var(--fg);
  font-size: 13px; font-weight: 600; text-decoration: none;
  box-shadow: 0 2px 10px rgba(0,0,0,.18);
}
.corner:hover { border-color: var(--accent); color: var(--accent); }
.corner-left { left: 18px; }
@media (max-width: 560px) { .corner { bottom: 10px; padding: 7px 12px; font-size: 12px; } }
`;

export const ADMIN_JS = `document.addEventListener("click", function (event) {
  var button = event.target.closest("button.copy");
  if (!button) return;
  var target = document.getElementById(button.getAttribute("data-copy-target"));
  if (!target) return;
  var text = target.innerText;
  var done = function () {
    var original = button.textContent;
    button.textContent = "Copied";
    setTimeout(function () { button.textContent = original; }, 1500);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, function () { select(target); });
  } else {
    select(target);
  }
});

function select(node) {
  var range = document.createRange();
  range.selectNodeContents(node);
  var selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

// The address domain is a per-browser convenience, not server configuration.
(function () {
  var KEY = "lite.addressDomain";
  var input = document.getElementById("addressDomain");
  if (!input) return;
  try {
    if (!input.value) input.value = localStorage.getItem(KEY) || "";
    input.form.addEventListener("submit", function () {
      try { localStorage.setItem(KEY, input.value.trim()); } catch (e) {}
    });
  } catch (e) {}
})();
`;
