// Builds documentation/guide/Blaze-UAV-User-Guide.pdf from pdf/user-guide.md.
// Run: npm run guide:pdf
import { readFileSync } from 'node:fs';
import { dirname, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const srcPath = resolve(here, 'pdf/user-guide.md');
const srcDir = dirname(srcPath);
const outPath = resolve(here, 'Blaze-UAV-User-Guide.pdf');
const version = JSON.parse(readFileSync(resolve(here, '../../package.json'), 'utf8')).version;

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function inline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, t, href) =>
      /^https?:/.test(href) ? `<a href="${href}">${t}</a>` : t);
}

function image(alt, src) {
  const file = resolve(srcDir, src);
  const mime = extname(file) === '.png' ? 'image/png' : 'image/jpeg';
  const data = readFileSync(file).toString('base64');
  return `<figure><img src="data:${mime};base64,${data}" alt="${esc(alt)}"><figcaption>${esc(alt)}</figcaption></figure>`;
}

function render(md) {
  const lines = md.replace(/\r/g, '').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    let m;
    if ((m = line.match(/^(#{2,3}) (.*)/))) {
      out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); i++; continue;
    }
    if (line.startsWith('```')) {
      const code = [];
      for (i++; i < lines.length && !lines[i].startsWith('```'); i++) code.push(lines[i]);
      i++;
      out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`); continue;
    }
    if ((m = line.match(/^!\[([^\]]*)\]\(([^)]+)\)/))) { out.push(image(m[1], m[2])); i++; continue; }
    if (line.startsWith('>')) {
      const body = [];
      for (; i < lines.length && lines[i].startsWith('>'); i++) body.push(lines[i].replace(/^> ?/, ''));
      const [title, ...rest] = body;
      out.push(`<aside><div class="box-title">${inline(title)}</div><p>${inline(rest.join(' '))}</p></aside>`);
      continue;
    }
    if (line.startsWith('|')) {
      const rows = [];
      for (; i < lines.length && lines[i].startsWith('|'); i++) rows.push(lines[i]);
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const head = cells(rows[0]).map((c) => `<th>${inline(c)}</th>`).join('');
      const body = rows.slice(2).map((r) => `<tr>${cells(r).map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('');
      out.push(`<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`);
      continue;
    }
    if (/^(\d+\.|-) /.test(line)) {
      const ordered = /^\d+\./.test(line);
      const items = [];
      for (; i < lines.length && (/^(\d+\.|-) /.test(lines[i]) || /^\s+- /.test(lines[i])); i++) {
        if (/^\s+- /.test(lines[i])) {
          const last = items[items.length - 1];
          last.sub.push(lines[i].replace(/^\s+- /, ''));
        } else {
          items.push({ text: lines[i].replace(/^(\d+\.|-) /, ''), sub: [] });
        }
      }
      // Continue numbering after a code block or image between items.
      const startAt = ordered ? Number(line.match(/^(\d+)/)[1]) : 1;
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}${startAt > 1 ? ` start="${startAt}"` : ''}>` + items.map((it) =>
        `<li>${inline(it.text)}${it.sub.length ? `<ul>${it.sub.map((s) => `<li>${inline(s)}</li>`).join('')}</ul>` : ''}</li>`).join('') + `</${tag}>`);
      continue;
    }
    const para = [];
    for (; i < lines.length && lines[i].trim() && !/^(#|```|!\[|>|\||\d+\. |- )/.test(lines[i]); i++) para.push(lines[i]);
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return out.join('\n');
}

const chapters = readFileSync(srcPath, 'utf8').split(/^# /m).filter((c) => c.trim()).map((c) => {
  const nl = c.indexOf('\n');
  return { title: c.slice(0, nl).trim(), body: c.slice(nl + 1) };
});

const date = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const toc = chapters.map((c, n) => `<li><a href="#ch${n + 1}"><span>${n + 1}.</span> ${inline(c.title)}</a></li>`).join('');
const content = chapters.map((c, n) =>
  `<section class="chapter" id="ch${n + 1}"><div class="ch-num">Chapter ${n + 1}</div><h1>${inline(c.title)}</h1>${render(c.body)}</section>`).join('\n');

const html = `<!doctype html><html><head><meta charset="utf-8"><title>Blaze UAV User Guide</title><style>
@page { size: A4; margin: 18mm 16mm 20mm; }
body { font-family: "Segoe UI", Arial, sans-serif; font-size: 10.5pt; line-height: 1.5; color: #1d232b; margin: 0; }
.cover { height: 250mm; display: flex; flex-direction: column; justify-content: center; page-break-after: always; }
.cover .brand { color: #e8590c; font-weight: 700; letter-spacing: .08em; font-size: 12pt; }
.cover h1 { font-size: 40pt; margin: 6mm 0 4mm; line-height: 1.1; }
.cover p { font-size: 14pt; color: #555; margin: 0; }
.cover .meta { margin-top: 20mm; font-size: 11pt; color: #777; }
.cover .bar { width: 40mm; height: 3mm; background: #e8590c; margin-bottom: 8mm; }
.toc { page-break-after: always; }
.toc h1 { font-size: 22pt; }
.toc ol { list-style: none; padding: 0; }
.toc li { padding: 2mm 0; border-bottom: 1px solid #eee; font-size: 12pt; }
.toc a { color: inherit; text-decoration: none; }
.toc span { color: #e8590c; font-weight: 700; display: inline-block; width: 10mm; }
.chapter { page-break-before: always; }
.ch-num { color: #e8590c; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; font-size: 9pt; }
h1 { font-size: 22pt; margin: 1mm 0 5mm; }
h2 { font-size: 14pt; margin: 7mm 0 2mm; border-bottom: 2px solid #f1f1f1; padding-bottom: 1mm; page-break-after: avoid; }
h3 { font-size: 12pt; page-break-after: avoid; }
li { margin: 1mm 0; }
code { font-family: Consolas, monospace; background: #f3f4f6; padding: 0 1mm; border-radius: 2px; font-size: 9.5pt; }
pre { background: #1d232b; color: #f3f4f6; padding: 3mm 4mm; border-radius: 3px; page-break-inside: avoid; }
pre code { background: none; color: inherit; }
table { border-collapse: collapse; width: 100%; margin: 3mm 0; page-break-inside: avoid; }
th { background: #fff4ec; text-align: left; }
th, td { border: 1px solid #e3e3e3; padding: 1.5mm 2.5mm; vertical-align: top; }
aside { background: #fff4ec; border-left: 4px solid #e8590c; padding: 2.5mm 4mm; margin: 4mm 0; border-radius: 2px; page-break-inside: avoid; }
aside .box-title { font-weight: 700; color: #b8450a; }
aside p { margin: 1mm 0 0; }
figure { margin: 4mm 0; page-break-inside: avoid; text-align: center; }
figure img { max-width: 100%; max-height: 110mm; border: 1px solid #ddd; border-radius: 3px; }
figcaption { font-size: 9pt; color: #666; margin-top: 1mm; }
</style></head><body>
<div class="cover"><div class="bar"></div><div class="brand">BLAZE UAV</div><h1>User Guide</h1>
<p>Design, check and fly your multicopter. A step-by-step guide for beginners.</p>
<div class="meta">Version ${version} · ${date}</div></div>
<div class="toc"><h1>Contents</h1><ol>${toc}</ol></div>
${content}
</body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent(html, { waitUntil: 'load' });
await page.pdf({
  path: outPath,
  format: 'A4',
  printBackground: true,
  displayHeaderFooter: true,
  headerTemplate: '<span></span>',
  footerTemplate: '<div style="font-size:8pt;color:#888;width:100%;padding:0 16mm;display:flex;justify-content:space-between;font-family:Segoe UI,Arial"><span>Blaze UAV User Guide</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>',
  margin: { top: '18mm', bottom: '20mm', left: '16mm', right: '16mm' },
});
await browser.close();
console.log(`Wrote ${outPath}`);
