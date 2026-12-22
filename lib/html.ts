// Server-rendered HTML kept deliberately simple so it works in the Kindle
// e-ink browser: no frameworks, no modern JS, high contrast, big tap targets.

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function page(title: string, body: string, extraHead = "", wrapClass = ""): Response {
  const wrapClassAttr = wrapClass ? " " + escapeHtml(wrapClass) : "";
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="/style.css">
${extraHead}
</head>
<body>
<div class="wrap${wrapClassAttr}">
<h1 class="brand"><a href="/">onkindle</a></h1>
${body}

<details class="appearance-settings" id="appearance-settings">
<summary>Appearance · Font settings</summary>
<label for="ok-font-choice">Font</label>
<select id="ok-font-choice">
<option value="Georgia, Bookerly, Times New Roman, serif">Georgia (default)</option>
<option value="Arial, Helvetica, sans-serif">Arial</option>
<option value="Verdana, Geneva, sans-serif">Verdana</option>
<option value="Times New Roman, Times, serif">Times New Roman</option>
<option value="Courier New, Courier, monospace">Courier New</option>
</select>
<label for="ok-size-choice">Text size</label>
<select id="ok-size-choice">
<option value="18px">Small</option>
<option value="20px">Medium</option>
<option value="23px">Large</option>
<option value="26px">Extra large</option>
</select>
<button type="button" id="ok-reset-appearance">Reset appearance</button>
<p class="hint" role="status" aria-live="polite">Your choices are saved on this device.</p>
</details>
<script>
(function () {
  var font = document.getElementById("ok-font-choice");
  var size = document.getElementById("ok-size-choice");
  var reset = document.getElementById("ok-reset-appearance");
  if (!font || !size) return;
  var defaultFont = "Georgia, Bookerly, Times New Roman, serif";
  var defaultSize = "20px";
  var fonts = [defaultFont, "Arial, Helvetica, sans-serif", "Verdana, Geneva, sans-serif", "Times New Roman, Times, serif", "Courier New, Courier, monospace"];
  var sizes = ["18px", "20px", "23px", "26px"];
  function apply() {
    var chosenFont = fonts.indexOf(font.value) >= 0 ? font.value : defaultFont;
    var chosenSize = sizes.indexOf(size.value) >= 0 ? size.value : defaultSize;
    document.body.style.setProperty("--ok-font", chosenFont);
    document.body.style.setProperty("--ok-font-size", chosenSize);
    try { localStorage.setItem("onkindle_appearance_v1", JSON.stringify({ font: chosenFont, size: chosenSize })); } catch (e) {}
  }
  try {
    var saved = JSON.parse(localStorage.getItem("onkindle_appearance_v1") || "null");
    if (saved && fonts.indexOf(saved.font) >= 0) font.value = saved.font;
    if (saved && sizes.indexOf(saved.size) >= 0) size.value = saved.size;
  } catch (e) {}
  apply();
  font.addEventListener("change", apply);
  size.addEventListener("change", apply);
  if (reset) reset.addEventListener("click", function () {
    font.value = defaultFont;
    size.value = defaultSize;
    try { localStorage.removeItem("onkindle_appearance_v1"); } catch (e) {}
    apply();
  });
}());
</script>
</div>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export function notice(text: string | null, kind: "error" | "ok" = "ok"): string {
  return text ? `<p class="notice ${kind}">${escapeHtml(text)}</p>` : "";
}

export function redirect(location: string): Response {
  return new Response(null, { status: 303, headers: { Location: location, "cache-control": "no-store" } });
}
