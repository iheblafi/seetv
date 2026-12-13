/** Escapes text for safe use inside HTML content and attribute values. */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Wraps page content in the shared see.tv layout; the title gets the site name appended. */
export function page({ title, body, refreshSeconds = 0 }) {
  const fullTitle = title ? `${title} · see.tv` : 'see.tv';
  return `<!doctype html>
<html lang="en" dir="ltr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(fullTitle)}</title>
<link rel="stylesheet" href="/static/site.css">${refreshSeconds ? `\n<meta http-equiv="refresh" content="${refreshSeconds}">` : ''}
</head>
<body>
<header class="site-header"><a class="brand" href="/">see.tv</a></header>
<main>
${body}
</main>
</body>
</html>`;
}
