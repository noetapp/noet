'use strict';
/* The Supabase project behind a token.json session: nothing is built in. From
   NOET_SUPABASE_URL + NOET_SUPABASE_ANON_KEY, else from the JSON file {url, anonKey} named by
   NOET_SUPABASE_FILE (default: supabase.json beside the program). null = not configured. */
const fs = require('fs');
const path = require('path');

module.exports = function supabaseConfig(env, dir) {
  env = env || process.env;
  let file = {};
  try { file = JSON.parse(fs.readFileSync(env.NOET_SUPABASE_FILE || path.join(dir || __dirname, 'supabase.json'), 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw new Error('supabase config unreadable: ' + e.message); }
  const url = String(env.NOET_SUPABASE_URL || file.url || '').replace(/\/+$/, '');
  const anonKey = String(env.NOET_SUPABASE_ANON_KEY || file.anonKey || '');
  return url && anonKey ? { url, anonKey } : null;
};
