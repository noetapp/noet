/* Writes noet-report-config.js into a STAGED bundle, for builds that send reports:
 *   node scripts/report-config.mjs <dest-file>
 *   NOET_REPORT_ENDPOINT  the intake's upload URL
 *   NOET_REPORT_PUBKEY    the app's public key, base64
 *   NOET_REPORT_KEY_ID    key ID, default 1
 *   NOET_REPORT_HMAC      the signing key, 64 hex chars (keep it out of the repository)
 * Unless all are there and well formed, the file is left alone and the build sends nothing. */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function reportConfigJs(vars) {
  const endpoint = vars.NOET_REPORT_ENDPOINT || '', publicKey = vars.NOET_REPORT_PUBKEY || '';
  const signingKey = vars.NOET_REPORT_HMAC || '', keyId = Number(vars.NOET_REPORT_KEY_ID || 1);
  if (!/^https:\/\/[^\s/]+\//.test(endpoint) || !publicKey || !/^[0-9a-fA-F]{64}$/.test(signingKey)
    || !Number.isInteger(keyId) || keyId < 1 || keyId > 255) return null;
  return 'window.__NOET_REPORT_CONFIG = ' + JSON.stringify({ endpoint, publicKey, keyId, signingKey }) + ';\n';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dest = process.argv[2];
  if (!dest) { console.error('usage: report-config.mjs <dest-file>'); process.exit(2); }
  const js = reportConfigJs(process.env);
  if (js) { writeFileSync(dest, js); console.log('report settings: on'); }
  else console.log('report settings: off (this build sends no reports)');
}
