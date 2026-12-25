#!/usr/bin/env node
// Stage source-app/ into desktop/www, the files the desktop app embeds.
//   node desktop/scripts/stage-web.mjs [dest-dir]
// The list is source-app/bundle-files.txt, the same one the web and iPhone bundles use.
// Differences from a web deploy: no service worker (the files are already local), no ?v=
// stamps (the app ships as one unit), the clean-install sync-config.js (sync off), and a
// Content-Security-Policy <meta> in every page.
//
// The policy is added here and NOT as tauri.conf.json's app.security.csp: with that set,
// Tauri re-serializes every .html at build time, which lowercases the attribute names in the
// template support.js reads back.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { reportConfigJs } from '../../scripts/report-config.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = path.join(ROOT, 'source-app');
const DEST = path.resolve(process.argv[2] || path.join(ROOT, 'desktop/www'));
const SKIP = new Set(['sw.js']);

const files = readFileSync(path.join(SRC, 'bundle-files.txt'), 'utf8').split('\n')
  .map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
  .map((l) => l.split(/\s+/)[0])
  .filter((f) => !SKIP.has(f));

// every local script the app page loads must be in the list
const page = readFileSync(path.join(SRC, 'Notes.dc.html'), 'utf8');
for (const [, s] of page.matchAll(/<script src="\.\/([^"?]+)"/g)) {
  if (!files.includes(s)) throw new Error(`Notes.dc.html loads ${s} but bundle-files.txt does not list it`);
}

// Scripts inside notes must not run: no 'unsafe-inline' for scripts, so an onerror= in a note is
// dead. Each page's own inline scripts are allowed by hash. 'unsafe-eval' is for support.js,
// which builds components with new Function.
// connect-src: device sync calls relay.noet.online, or a server the user types in, from the page, so
// any https address is allowed (images already load from any of them), plus this computer's own
// loopback for a server run on it: the addresses devsync accepts (isSecureBase). AI calls still go
// through Rust.
function policy(html) {
  const hashes = [...html.matchAll(/<script\b(?![^>]*\b(?:src|type)\s*=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((m) => ` 'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`);
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-eval'${hashes.join('')}`,
    "style-src 'self' 'unsafe-inline'",
    "connect-src 'self' ipc: http://ipc.localhost blob: data: https: http://localhost:* http://127.0.0.1:*",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob:",
    "font-src 'self' data:",
    "frame-src 'self' blob:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'"
  ].join('; ');
}

rmSync(DEST, { recursive: true, force: true });
mkdirSync(DEST, { recursive: true });
for (const f of files) {
  const from = path.join(SRC, f), to = path.join(DEST, f);
  if (!f.endsWith('.html')) { copyFileSync(from, to); continue; }
  const html = readFileSync(from, 'utf8');
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy(html)}">`;
  // first thing in the document that can carry it: right after <head> or <meta charset>
  const anchor = /<head[^>]*>|<meta charset=[^>]*>/i.exec(html);
  if (!anchor) throw new Error(`${f}: no <head> or <meta charset> to put the policy after`);
  const at = anchor.index + anchor[0].length;
  writeFileSync(to, html.slice(0, at) + '\n' + meta + html.slice(at));
}
/* Report intake: the NOET_REPORT_* variables, or, only when release.sh asks (NOET_REPORT_LOCAL=1, the
   build may run on another machine), desktop/report-config.local.js. A file left over from an earlier
   release is never picked up on its own. Neither: the app sends nothing. */
const local = path.join(ROOT, 'desktop/report-config.local.js');
const report = reportConfigJs(process.env) || (process.env.NOET_REPORT_LOCAL === '1' && existsSync(local) ? readFileSync(local, 'utf8') : null);
if (report) writeFileSync(path.join(DEST, 'noet-report-config.js'), report);
console.log(`staged ${files.length} files -> ${DEST}; report settings ${report ? 'on' : 'off'}`);
