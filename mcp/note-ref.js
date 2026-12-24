'use strict';
/* A note reference an agent may be handed: a bare id, or a Noet link copied with the app's
   "Copy link for agent" (https://<host>/#note=<id>). Returns the id to look up. */
function noteIdFrom(s) {
  if (typeof s !== 'string') return s;
  const m = /[#?&]note=([^&#\s]+)/.exec(s);
  if (!m) return s.trim();
  try { return decodeURIComponent(m[1]).trim(); } catch (e) { return m[1]; }
}
module.exports = { noteIdFrom };
