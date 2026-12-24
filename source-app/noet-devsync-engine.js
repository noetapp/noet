/* devsync b2155ff82c2c776edfb07d52d65449adef0da02d. Vendored by scripts/vendor-devsync.sh: do not edit. */
(function (root, factory) {
  if (typeof define === 'function' && define.amd) define([], factory);
  else if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.devsync = factory();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';
// src/b64.ts
var ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
var REV = Object.create(null);
for (let i = 0;i < ALPHA.length; i++)
  REV[ALPHA[i]] = i;
function b64urlEncode(bytes) {
  let out = "";
  let i = 0;
  for (;i + 2 < bytes.length; i += 3) {
    const n = bytes[i] << 16 | bytes[i + 1] << 8 | bytes[i + 2];
    out += ALPHA[n >> 18 & 63] + ALPHA[n >> 12 & 63] + ALPHA[n >> 6 & 63] + ALPHA[n & 63];
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i] << 16;
    out += ALPHA[n >> 18 & 63] + ALPHA[n >> 12 & 63];
  } else if (rest === 2) {
    const n = bytes[i] << 16 | bytes[i + 1] << 8;
    out += ALPHA[n >> 18 & 63] + ALPHA[n >> 12 & 63] + ALPHA[n >> 6 & 63];
  }
  return out;
}
function b64urlDecode(s) {
  if (typeof s !== "string" || s.length % 4 === 1)
    throw new Error("bad base64url");
  const out = new Uint8Array(Math.floor(s.length * 3 / 4));
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0;i < s.length; i++) {
    const v = REV[s[i]];
    if (v === undefined)
      throw new Error("bad base64url");
    acc = (acc << 6 | v) & 65535;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = acc >> bits & 255;
    }
  }
  if (b64urlEncode(out) !== s)
    throw new Error("bad base64url");
  return out;
}
var hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
function unhex(h) {
  if (h.length % 2 || /[^0-9a-f]/.test(h))
    throw new Error("bad hex");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0;i < out.length; i++)
    out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}
// src/canon.ts
function canonicalJson(v) {
  if (v === null)
    return "null";
  switch (typeof v) {
    case "string":
      return JSON.stringify(v);
    case "number":
      if (!Number.isFinite(v))
        throw new TypeError("non-finite number");
      return JSON.stringify(v);
    case "boolean":
      return v ? "true" : "false";
    case "object": {
      if (Array.isArray(v)) {
        let s = "[";
        for (let i = 0;i < v.length; i++)
          s += (i ? "," : "") + (v[i] === undefined ? "null" : canonicalJson(v[i]));
        return s + "]";
      }
      const o = v;
      const keys = Object.keys(o).sort();
      let s = "{";
      let first = true;
      for (const k of keys) {
        if (o[k] === undefined)
          continue;
        s += (first ? "" : ",") + JSON.stringify(k) + ":" + canonicalJson(o[k]);
        first = false;
      }
      return s + "}";
    }
    default:
      throw new TypeError("not JSON: " + typeof v);
  }
}
var LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
function assertWellFormed(v) {
  if (typeof v === "string") {
    if (LONE_SURROGATE.test(v))
      throw new TypeError("lone surrogate");
  } else if (Array.isArray(v)) {
    for (const x of v)
      assertWellFormed(x);
  } else if (typeof v === "object" && v !== null) {
    for (const k of Object.keys(v)) {
      if (LONE_SURROGATE.test(k))
        throw new TypeError("lone surrogate");
      assertWellFormed(v[k]);
    }
  }
}
function parseWireJson(text) {
  const v = JSON.parse(text);
  assertWellFormed(v);
  return v;
}
var dict = () => Object.create(null);
var has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
// src/hlc.ts
var HLC_RE = /^[0-9a-f]{16}-[A-Za-z0-9_-]{8}$/;
var DEVICE_RE = /^[A-Za-z0-9_-]{8}$/;
var SKEW_MS = 300000;
function encodeHlc(l, c, device) {
  return l.toString(16).padStart(12, "0") + c.toString(16).padStart(4, "0") + "-" + device;
}
var isHlc = (s) => typeof s === "string" && HLC_RE.test(s);
var hlcPhysical = (h) => parseInt(h.slice(0, 12), 16);
var hlcDevice = (h) => h.slice(17);
function tick(clock, wall) {
  let l = Math.max(clock.l, wall);
  let c = l === clock.l ? clock.c + 1 : 0;
  if (c > 65535) {
    l += 1;
    c = 0;
  }
  return { l, c };
}
function receive(clock, wall, batch) {
  const cap = wall + SKEW_MS;
  let m = null;
  let over = null;
  for (const h of batch) {
    if (hlcPhysical(h) > cap) {
      if (over === null || h > over)
        over = h;
    } else if (m === null || h > m)
      m = h;
  }
  const skew = over === null ? undefined : { device: hlcDevice(over), aheadMs: hlcPhysical(over) - wall };
  if (m === null)
    return skew ? { clock, skew } : { clock };
  const lm = hlcPhysical(m);
  const cm = parseInt(m.slice(12, 16), 16);
  let l = Math.max(clock.l, lm, wall);
  let c;
  if (l === clock.l && l === lm)
    c = Math.max(clock.c, cm) + 1;
  else if (l === clock.l)
    c = clock.c + 1;
  else if (l === lm)
    c = cm + 1;
  else
    c = 0;
  if (c > 65535) {
    l += 1;
    c = 0;
  }
  const next = { l, c };
  return skew ? { clock: next, skew } : { clock: next };
}
// src/sha256.ts
function iroot(n, k) {
  if (n < 2n)
    return n;
  let x = 1n << BigInt(n.toString(2).length) / k + 1n;
  for (;; ) {
    const y = ((k - 1n) * x + n / x ** (k - 1n)) / k;
    if (y >= x)
      return x;
    x = y;
  }
}
var PRIMES = [];
for (let c = 2;PRIMES.length < 64; c++)
  if (PRIMES.every((p) => c % p !== 0))
    PRIMES.push(c);
var K = Uint32Array.from(PRIMES, (p) => Number(iroot(BigInt(p) << 96n, 3n) & 0xffffffffn));
var H0 = Uint32Array.from(PRIMES.slice(0, 8), (p) => Number(iroot(BigInt(p) << 64n, 2n) & 0xffffffffn));
var rotr = (x, n) => (x >>> n | x << 32 - n) >>> 0;
function sha256Sync(data) {
  const bits = data.length * 8;
  const padded = new Uint8Array(data.length + 9 + 63 >> 6 << 6);
  padded.set(data);
  padded[data.length] = 128;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Math.floor(bits / 2 ** 32));
  dv.setUint32(padded.length - 4, bits >>> 0);
  const h = H0.slice();
  const w = new Uint32Array(64);
  for (let off = 0;off < padded.length; off += 64) {
    for (let i = 0;i < 16; i++)
      w[i] = dv.getUint32(off + 4 * i);
    for (let i = 16;i < 64; i++) {
      const x = w[i - 15];
      const y = w[i - 2];
      const s0 = rotr(x, 7) ^ rotr(x, 18) ^ x >>> 3;
      const s1 = rotr(y, 17) ^ rotr(y, 19) ^ y >>> 10;
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0;i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = e & f ^ ~e & g;
      const t1 = hh + s1 + ch + K[i] + w[i];
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = a & b ^ a & c ^ b & c;
      const t2 = s0 + maj;
      hh = g;
      g = f;
      f = e;
      e = d + t1 >>> 0;
      d = c;
      c = b;
      b = a;
      a = t1 + t2 >>> 0;
    }
    const add = [a, b, c, d, e, f, g, hh];
    for (let i = 0;i < 8; i++)
      h[i] = h[i] + add[i] >>> 0;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0;i < 8; i++)
    ov.setUint32(4 * i, h[i]);
  return out;
}

// src/merge.ts
var emptyState = () => ({ v: 1, colls: dict() });
var COLL_RE = /^[A-Za-z0-9_.-]{1,64}$/;
var REG_RE = /^[A-Za-z0-9_.-]{1,64}$/;
var enc = new TextEncoder;
function collSchema(schema, coll) {
  const cs = schema?.collections;
  return (cs && has(cs, coll) ? cs[coll] : undefined) ?? {};
}
var isObj = (x) => typeof x === "object" && x !== null && !Array.isArray(x);
function validVv(x) {
  if (!isObj(x))
    return null;
  const out = dict();
  for (const k of Object.keys(x)) {
    const n = x[k];
    if (!DEVICE_RE.test(k) || typeof n !== "number" || !Number.isSafeInteger(n) || n < 1 || n > Number.MAX_SAFE_INTEGER - 1)
      return null;
    out[k] = n;
  }
  return out;
}
function validateChange(raw) {
  if (!isObj(raw))
    return null;
  const { coll, id, alive, fields, vv } = raw;
  if (typeof coll !== "string" || !COLL_RE.test(coll))
    return null;
  if (typeof id !== "string" || id.length === 0)
    return null;
  const idBytes = enc.encode(id).length;
  if (idBytes < 1 || idBytes > 256)
    return null;
  const out = { coll, id, fields: dict() };
  if (alive !== undefined) {
    if (!Array.isArray(alive) || alive.length !== 2 || typeof alive[0] !== "boolean" || !isHlc(alive[1]))
      return null;
    out.alive = [alive[0], alive[1]];
  }
  if (!isObj(fields))
    return null;
  for (const name of Object.keys(fields)) {
    const e = fields[name];
    if (!REG_RE.test(name) || !Array.isArray(e) || e.length !== 2 || e[0] === undefined || !isHlc(e[1]))
      return null;
    out.fields[name] = [e[0], e[1]];
  }
  if (vv !== undefined) {
    const v = validVv(vv);
    if (!v)
      return null;
    out.vv = v;
  }
  return out;
}
function lwwPick(a, b) {
  if (!a)
    return b;
  if (b[1] !== a[1])
    return b[1] > a[1] ? b : a;
  return canonicalJson(b[0]) > canonicalJson(a[0]) ? b : a;
}
var vvGet = (v, k) => has(v, k) ? v[k] : 0;
function vvLeq(a, b) {
  for (const k of Object.keys(a))
    if (a[k] > vvGet(b, k))
      return false;
  return true;
}
var vvEqual = (a, b) => vvLeq(a, b) && vvLeq(b, a);
var vvLt = (a, b) => vvLeq(a, b) && !vvLeq(b, a);
function headCmp(x, y) {
  if (x[1] !== y[1])
    return x[1] > y[1] ? -1 : 1;
  const jx = canonicalJson(x);
  const jy = canonicalJson(y);
  return jx === jy ? 0 : jx > jy ? -1 : 1;
}
function addHead(heads, w) {
  for (const x of heads)
    if (vvLt(w[2], x[2]))
      return heads;
  const same = heads.findIndex((x) => vvEqual(x[2], w[2]));
  let next;
  if (same >= 0) {
    next = heads.slice();
    if (headCmp(w, heads[same]) < 0)
      next[same] = w;
  } else {
    next = heads.filter((x) => !vvLt(x[2], w[2]));
    next.push(w);
  }
  return next.sort(headCmp);
}
function mergeChange(state, raw, schema) {
  const ch = validateChange(raw);
  if (!ch)
    return null;
  const names = Object.keys(ch.fields);
  if (!ch.alive && names.length === 0)
    return ch;
  const forks = collSchema(schema, ch.coll).fork;
  const coll = has(state.colls, ch.coll) ? state.colls[ch.coll] : state.colls[ch.coll] = dict();
  const rec = has(coll, ch.id) ? coll[ch.id] : coll[ch.id] = { fields: dict() };
  if (ch.alive)
    rec.alive = lwwPick(rec.alive, ch.alive);
  for (const r of names) {
    const [v, h] = ch.fields[r];
    if (forks && forks.includes(r)) {
      const heads = rec.heads ??= dict();
      heads[r] = addHead(has(heads, r) ? heads[r] : [], [v, h, ch.vv ?? dict()]);
    } else {
      rec.fields[r] = lwwPick(has(rec.fields, r) ? rec.fields[r] : undefined, [v, h]);
    }
  }
  return ch;
}
var isVisible = (rec) => !!rec && !!rec.alive && rec.alive[0] === true;
function canonicalState(state) {
  return canonicalJson(state);
}
function reviveState(json) {
  const out = emptyState();
  if (!isObj(json) || !isObj(json.colls))
    return out;
  for (const coll of Object.keys(json.colls)) {
    const recs = json.colls[coll];
    if (!isObj(recs))
      continue;
    for (const id of Object.keys(recs)) {
      const rec = recs[id];
      if (!isObj(rec))
        continue;
      const base = { coll, id, fields: isObj(rec.fields) ? rec.fields : {} };
      if (rec.alive !== undefined)
        base.alive = rec.alive;
      mergeChange(out, base);
      if (!isObj(rec.heads))
        continue;
      for (const f of Object.keys(rec.heads)) {
        const hs = rec.heads[f];
        if (!REG_RE.test(f) || !Array.isArray(hs))
          continue;
        for (const h of hs) {
          if (!Array.isArray(h) || h.length !== 3 || h[0] === undefined || !isHlc(h[1]))
            continue;
          const vv = validVv(h[2]);
          if (!vv)
            continue;
          const c = has(out.colls, coll) ? out.colls[coll] : out.colls[coll] = dict();
          const r = has(c, id) ? c[id] : c[id] = { fields: dict() };
          const heads = r.heads ??= dict();
          heads[f] = addHead(has(heads, f) ? heads[f] : [], [h[0], h[1], vv]);
        }
      }
    }
  }
  return out;
}
function stateToChanges(state) {
  const out = [];
  for (const coll of Object.keys(state.colls).sort()) {
    const recs = state.colls[coll];
    for (const id of Object.keys(recs).sort()) {
      const rec = recs[id];
      const names = Object.keys(rec.fields);
      if (rec.alive || names.length) {
        const ch = { coll, id, fields: {} };
        if (rec.alive)
          ch.alive = [rec.alive[0], rec.alive[1]];
        for (const n of names)
          ch.fields[n] = [rec.fields[n][0], rec.fields[n][1]];
        out.push(ch);
      }
      if (rec.heads) {
        for (const f of Object.keys(rec.heads).sort()) {
          for (const h of rec.heads[f])
            out.push({ coll, id, fields: { [f]: [h[0], h[1]] }, vv: { ...h[2] } });
        }
      }
    }
  }
  return out;
}
function changeHlcs(ch) {
  const out = [];
  if (ch.alive)
    out.push(ch.alive[1]);
  for (const k of Object.keys(ch.fields))
    out.push(ch.fields[k][1]);
  return out;
}
function registerValue(rec, name) {
  if (!rec)
    return;
  if (has(rec.fields, name))
    return rec.fields[name][0];
  if (rec.heads && has(rec.heads, name) && rec.heads[name].length)
    return rec.heads[name][0][0];
  return;
}
function recordValues(rec, cs = {}) {
  const out = {};
  const regs = new Set([...Object.keys(rec.fields), ...Object.keys(rec.heads ?? {})]);
  for (const r of regs) {
    const v = registerValue(rec, r);
    if (cs.groups && has(cs.groups, r) && isObj(v))
      Object.assign(out, v);
    else
      out[r] = v;
  }
  return out;
}
async function sha256(s) {
  return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", enc.encode(s)));
}
function uuid8(digest) {
  const b = digest.slice(0, 16);
  b[6] = b[6] & 15 | 128;
  b[8] = b[8] & 63 | 128;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
async function copyId(recordId, loserHlc) {
  return uuid8(await sha256(recordId + "|" + loserHlc));
}
function copyIdSync(recordId, loserHlc) {
  return uuid8(sha256Sync(enc.encode(recordId + "|" + loserHlc)));
}
function supersededCopy(state, schema, coll, id, ch, h) {
  const cs = collSchema(schema, coll);
  const rec = state.colls[coll][id];
  const written = (cs.fork ?? []).filter((f) => has(ch.fields, f));
  const vv = ch.vv ?? dict();
  const landed = written.every((f) => (rec.heads?.[f] ?? []).some((hd) => hd[1] === h && canonicalJson(hd[0]) === canonicalJson(ch.fields[f][0]) && vvEqual(hd[2], vv)));
  if (landed)
    return null;
  const H0 = "0000000000000000-" + hlcDevice(h);
  const fields = {};
  for (const r of Object.keys(rec.fields))
    fields[r] = [rec.fields[r][0], H0];
  for (const f of cs.fork ?? []) {
    if (has(ch.fields, f))
      fields[f] = [ch.fields[f][0], H0];
    else {
      const v = registerValue(rec, f);
      if (v !== undefined)
        fields[f] = [v, H0];
    }
  }
  if (cs.titleField && !written.includes(cs.titleField))
    fields[cs.titleField] = [conflictTitle(registerValue(rec, cs.titleField), h), H0];
  return { coll, id: copyIdSync(id, h), alive: [true, H0], fields, vv: {} };
}
function conflictTitle(title, loserHlc) {
  const t = typeof title === "string" && title.length > 0 ? title : "Untitled";
  const iso = new Date(hlcPhysical(loserHlc)).toISOString();
  return `${t} (conflict · ${hlcDevice(loserHlc)} · ${iso.slice(0, 10)} ${iso.slice(11, 16)})`;
}
async function detectForks(state, schema, only) {
  const targets = [];
  if (only) {
    for (const [c, i] of only)
      if (has(state.colls, c) && has(state.colls[c], i))
        targets.push([c, i]);
  } else {
    for (const c of Object.keys(state.colls))
      for (const i of Object.keys(state.colls[c]))
        targets.push([c, i]);
  }
  const out = new Map;
  for (const [coll, id] of targets) {
    const cs = collSchema(schema, coll);
    if (!cs.fork || !cs.fork.length)
      continue;
    const rec = state.colls[coll][id];
    if (!rec.heads)
      continue;
    const losers = new Set;
    for (const f of cs.fork) {
      const hs = rec.heads[f];
      if (hs && hs.length >= 2)
        for (let i = 1;i < hs.length; i++)
          losers.add(hs[i][1]);
    }
    for (const L of losers) {
      const cid = await copyId(id, L);
      if (has(state.colls[coll], cid))
        continue;
      const H0 = "0000000000000000-" + hlcDevice(L);
      const fields = {};
      for (const r of Object.keys(rec.fields))
        fields[r] = [rec.fields[r][0], H0];
      if (cs.titleField)
        fields[cs.titleField] = [conflictTitle(registerValue(rec, cs.titleField), L), H0];
      for (const f of cs.fork) {
        const hs = rec.heads[f];
        if (!hs || !hs.length)
          continue;
        if (cs.titleField === f)
          continue;
        const h = hs.find((x) => x[1] === L) ?? hs[0];
        fields[f] = [h[0], H0];
      }
      out.set(coll + "\x00" + cid, { coll, id: cid, alive: [true, H0], fields, vv: {} });
    }
  }
  return [...out.entries()].sort((a, b) => {
    const x = a[1];
    const y = b[1];
    return x.coll !== y.coll ? x.coll < y.coll ? -1 : 1 : x.id < y.id ? -1 : x.id > y.id ? 1 : 0;
  }).map((e) => e[1]);
}
// src/writer.ts
var VV_MAX = Number.MAX_SAFE_INTEGER - 1;
var FORK_COUNTER_SEED = 2 ** 40;
function buildChange(state, schema, device, h, op, vvSelf) {
  const cs = collSchema(schema, op.coll);
  const rec = has(state.colls, op.coll) && has(state.colls[op.coll], op.id) ? state.colls[op.coll][op.id] : undefined;
  const ch = { coll: op.coll, id: op.id, fields: {} };
  if (op.type === "delete") {
    ch.alive = [false, h];
    return ch;
  }
  if (op.type === "restore") {
    ch.alive = [true, h];
    return ch;
  }
  if (op.type === "create" || cs.editRevives)
    ch.alive = [true, h];
  const input = op.fields ?? {};
  const memberOf = new Map;
  for (const [g, members] of Object.entries(cs.groups ?? {}))
    for (const m of members)
      memberOf.set(m, g);
  const groupVals = new Map;
  for (const name of Object.keys(input)) {
    const g = memberOf.get(name);
    if (g === undefined) {
      ch.fields[name] = [input[name], h];
      continue;
    }
    let v = groupVals.get(g);
    if (!v) {
      const cur = registerValue(rec, g);
      v = cur && typeof cur === "object" && !Array.isArray(cur) ? { ...cur } : {};
      groupVals.set(g, v);
    }
    v[name] = input[name];
  }
  for (const [g, v] of groupVals)
    ch.fields[g] = [v, h];
  const forks = (cs.fork ?? []).filter((f) => has(ch.fields, f));
  if (forks.length)
    ch.vv = nextVv(rec, cs.fork ?? [], device, vvSelf);
  return ch;
}
function nextVv(rec, forkRegs, device, vvSelf) {
  const vv = dict();
  if (rec?.heads) {
    for (const f of forkRegs) {
      for (const hd of rec.heads[f] ?? []) {
        for (const k of Object.keys(hd[2]))
          if (k !== device)
            vv[k] = Math.max(vv[k] ?? 0, hd[2][k]);
      }
    }
  }
  if (!Number.isSafeInteger(vvSelf) || vvSelf < 0)
    throw new RangeError("vvSelf is not a counter (load the store through the engine)");
  const next = vvSelf + 1;
  if (next > VV_MAX)
    throw new RangeError("vv counter exhausted");
  vv[device] = next;
  return { ...vv };
}
// src/crypto.ts
var subtle = () => globalThis.crypto.subtle;
var te = new TextEncoder;
var td = new TextDecoder("utf-8", { fatal: true });
var ENVELOPE_MAX_BYTES = 524288;
var CURSOR_RE = /^[A-Za-z0-9._-]{1,64}$/;
var randomBytes = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
var generateLibraryKey = () => randomBytes(32);
var generateDeviceId = () => b64urlEncode(randomBytes(6));
async function hkdf(k, info, bytes) {
  const ikm = await subtle().importKey("raw", k, "HKDF", false, ["deriveBits"]);
  const bits = await subtle().deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: te.encode(info) }, ikm, bytes * 8);
  return new Uint8Array(bits);
}
var importEncKey = (raw) => subtle().importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
async function deriveKeys(K) {
  if (K.length !== 32)
    throw new Error("library key must be 32 bytes");
  const mailbox = await hkdf(K, "devsync/mailbox", 16);
  const auth = await hkdf(K, "devsync/auth", 32);
  const enc = await hkdf(K, "devsync/enc", 32);
  return {
    mailboxId: b64urlEncode(mailbox),
    authKey: b64urlEncode(auth),
    encKey: await importEncKey(enc),
    hmacKey: await subtle().importKey("raw", auth, { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  };
}
async function seal(key, iv, aad, plaintext) {
  const ct = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: te.encode(aad), tagLength: 128 }, key, te.encode(plaintext));
  return new Uint8Array(ct);
}
async function open(key, iv, aad, ct) {
  const pt = await subtle().decrypt({ name: "AES-GCM", iv, additionalData: te.encode(aad), tagLength: 128 }, key, ct);
  return td.decode(pt);
}
var isObj2 = (x) => typeof x === "object" && x !== null && !Array.isArray(x);
function decodeIvCt(o) {
  if (typeof o.iv !== "string" || typeof o.ct !== "string")
    throw new Error("bad envelope");
  const iv = b64urlDecode(o.iv);
  const ct = b64urlDecode(o.ct);
  if (iv.length !== 12 || ct.length < 16)
    throw new Error("bad envelope");
  return { iv, ct };
}
var envelopeAad = (mailboxId, device, dseq) => `${mailboxId}|${device}|${dseq}`;
function envelopeSize(device, dseq, plainBytes) {
  const n = plainBytes + 16;
  const ctChars = Math.floor(n / 3) * 4 + (n % 3 === 0 ? 0 : n % 3 + 1);
  return `{"v":1,"device":"${device}","dseq":${dseq},"iv":"","ct":""}`.length + 16 + ctChars;
}
async function encryptEnvelope(keys, device, dseq, plaintext, iv = randomBytes(12)) {
  if (!DEVICE_RE.test(device) || !Number.isSafeInteger(dseq) || dseq < 1)
    throw new Error("bad device or dseq");
  const ct = await seal(keys.encKey, iv, envelopeAad(keys.mailboxId, device, dseq), plaintext);
  return JSON.stringify({ v: 1, device, dseq, iv: b64urlEncode(iv), ct: b64urlEncode(ct) });
}
async function decryptEnvelope(keys, env) {
  const o = typeof env === "string" ? JSON.parse(env) : env;
  if (!isObj2(o) || o.v !== 1)
    throw new Error("bad envelope");
  const { device, dseq } = o;
  if (typeof device !== "string" || !DEVICE_RE.test(device) || typeof dseq !== "number" || !Number.isSafeInteger(dseq) || dseq < 1) {
    throw new Error("bad envelope");
  }
  const { iv, ct } = decodeIvCt(o);
  return open(keys.encKey, iv, envelopeAad(keys.mailboxId, device, dseq), ct);
}
var snapshotAad = (mailboxId, cursor) => `${mailboxId}|~snapshot|${cursor}`;
async function encryptSnapshot(keys, cursor, plaintext, iv = randomBytes(12)) {
  if (!CURSOR_RE.test(cursor))
    throw new Error("bad cursor");
  const ct = await seal(keys.encKey, iv, snapshotAad(keys.mailboxId, cursor), plaintext);
  return JSON.stringify({ v: 1, cursor, iv: b64urlEncode(iv), ct: b64urlEncode(ct) });
}
async function decryptSnapshot(keys, body) {
  const o = typeof body === "string" ? JSON.parse(body) : body;
  if (!isObj2(o) || o.v !== 1 || typeof o.cursor !== "string" || !CURSOR_RE.test(o.cursor))
    throw new Error("bad snapshot");
  const { iv, ct } = decodeIvCt(o);
  return { cursor: o.cursor, plaintext: await open(keys.encKey, iv, snapshotAad(keys.mailboxId, o.cursor), ct) };
}
var FILE_ID_RE = /^[A-Za-z0-9_-]{22}$/;
var FILE_OVERHEAD = 29;
var fileAad = (mailboxId, file) => `${mailboxId}|~file|${file}`;
var generateFileId = () => b64urlEncode(randomBytes(16));
async function encryptFile(keys, file, bytes, iv = randomBytes(12)) {
  if (!FILE_ID_RE.test(file))
    throw new Error("bad file id");
  const ct = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: te.encode(fileAad(keys.mailboxId, file)), tagLength: 128 }, keys.encKey, bytes);
  const out = new Uint8Array(13 + ct.byteLength);
  out[0] = 1;
  out.set(iv, 1);
  out.set(new Uint8Array(ct), 13);
  return out;
}
async function decryptFile(keys, file, blob) {
  if (blob.length < FILE_OVERHEAD || blob[0] !== 1)
    throw new Error("bad file blob");
  const pt = await subtle().decrypt({ name: "AES-GCM", iv: blob.subarray(1, 13), additionalData: te.encode(fileAad(keys.mailboxId, file)), tagLength: 128 }, keys.encKey, blob.subarray(13));
  return new Uint8Array(pt);
}
async function sha256b64(data) {
  const bytes = typeof data === "string" ? te.encode(data) : data;
  return b64urlEncode(new Uint8Array(await subtle().digest("SHA-256", bytes)));
}
var canonicalRequest = (method, target, time, bodyHash) => `${method}|${target}|${time}|${bodyHash}`;
async function signRequest(hmacKey, method, target, time, body = "") {
  const canonical = canonicalRequest(method.toUpperCase(), target, time, await sha256b64(body));
  return b64urlEncode(new Uint8Array(await subtle().sign("HMAC", hmacKey, te.encode(canonical))));
}
var importHmacKey = (raw) => subtle().importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
// src/client.ts
var MAX_RETRY_AFTER_S = 86400;
var FILE_TIMEOUT_MS = 1200000;
function isSecureBase(baseUrl) {
  let u;
  try {
    u = new URL(baseUrl);
  } catch {
    return false;
  }
  if (u.username !== "" || u.password !== "")
    return false;
  if (u.protocol === "https:")
    return true;
  return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]");
}
function normaliseEndpoint(baseUrl) {
  try {
    const u = new URL(baseUrl);
    if (u.host === "")
      return;
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return;
  }
}

class RelayClient {
  o;
  offset = 0;
  lan;
  mayBeAway;
  base;
  m;
  fetchFn;
  gateOk;
  constructor(o) {
    this.o = o;
    this.lan = o.lan === true;
    this.mayBeAway = o.mayBeAway === true;
    this.base = o.baseUrl.replace(/\/+$/, "");
    this.m = `/v1/m/${o.keys.mailboxId}`;
    this.gateOk = isSecureBase(this.base);
    this.fetchFn = o.fetch ?? ((u, i) => globalThis.fetch(u, i));
  }
  get endpoint() {
    return normaliseEndpoint(this.base);
  }
  wall() {
    return (this.o.now ?? Date.now)();
  }
  async send(method, target, body, signed, authKeyForSig, file = false) {
    const headers = {};
    if (body !== undefined)
      headers["Content-Type"] = typeof body === "string" ? "application/json" : "application/octet-stream";
    if (this.gateOk && (method === "POST" || method === "PUT")) {
      const g = typeof this.o.gateToken === "function" ? this.o.gateToken() : this.o.gateToken;
      if (g)
        headers["X-Devsync-Gate"] = g;
    }
    if (signed) {
      const time = String(Math.round(this.wall() + this.offset));
      headers["X-Devsync-Time"] = time;
      headers["X-Devsync-Sig"] = await signRequest(authKeyForSig ?? this.o.keys.hmacKey, method, target, time, body ?? "");
    }
    const ac = new AbortController;
    const t = setTimeout(() => ac.abort(), file ? Math.max(this.o.fileTimeoutMs ?? 0, FILE_TIMEOUT_MS) : this.o.timeoutMs ?? 30000);
    try {
      const res = await this.fetchFn(this.base + target, { method, headers, body, signal: ac.signal });
      let json = null;
      if (file && method === "GET" && res.status === 200) {
        if (!res.arrayBuffer)
          throw new Error("fetch has no arrayBuffer(): cannot download files");
        json = new Uint8Array(await res.arrayBuffer());
      } else {
        const text = await res.text();
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = null;
        }
      }
      const ra = res.headers.get("Retry-After");
      const out = { status: res.status, body: json };
      if (ra !== null && /^[0-9]+$/.test(ra))
        out.retryAfter = Math.min(Number(ra), MAX_RETRY_AFTER_S);
      return out;
    } finally {
      clearTimeout(t);
    }
  }
  async signed(method, target, body, key, file = false) {
    let r = await this.send(method, target, body, true, key, file);
    if (r.status === 401 && r.body && r.body.error === "time" && typeof r.body.now === "number") {
      this.offset = r.body.now - this.wall();
      if (Math.abs(this.offset) > SKEW_MS)
        this.o.onEvent?.({ type: "clock", offsetMs: this.offset });
      r = await this.send(method, target, body, true, key, file);
    }
    return r;
  }
  info() {
    return this.send("GET", "/v1/info", undefined, false);
  }
  register() {
    if (this.lan)
      return Promise.reject(new Error("LAN transport: registration is local to the host and never sent over the network"));
    if (!this.gateOk)
      return Promise.reject(new Error("refusing to send the authKey over plain http to a non-loopback relay"));
    return this.signed("POST", this.m, JSON.stringify({ authKey: this.o.keys.authKey }));
  }
  putEnvelope(device, dseq, body) {
    return this.signed("PUT", `${this.m}/e/${device}/${dseq}`, body);
  }
  getPage(after, limit, device) {
    const q = (after ? `after=${after}&` : "") + `limit=${limit}` + (device ? `&device=${device}` : "");
    return this.signed("GET", `${this.m}/e?${q}`);
  }
  getSnapshot() {
    return this.signed("GET", `${this.m}/snapshot`);
  }
  putSnapshot(body) {
    return this.signed("PUT", `${this.m}/snapshot`, body);
  }
  deleteMailbox() {
    return this.signed("DELETE", this.m);
  }
  async deleteOldMailbox(mailboxId, authKey) {
    if (!/^[A-Za-z0-9_-]{22}$/.test(mailboxId))
      throw new Error("bad mailboxId");
    const key = await importHmacKey(b64urlDecode(authKey));
    return this.signed("DELETE", `/v1/m/${mailboxId}`, undefined, key);
  }
  dev(device) {
    if (!DEVICE_RE.test(device))
      throw new Error("bad device id");
    return `${this.m}/d/${device}`;
  }
  file(device, file, action) {
    if (!DEVICE_RE.test(device) || file !== undefined && !FILE_ID_RE.test(file))
      throw new Error("bad device or file id");
    return `${this.m}/f${file === undefined ? "" : `/${file}`}${action ? `/${action}` : ""}?device=${device}`;
  }
  joinDevice(device, resend) {
    return this.signed("PUT", this.dev(device), JSON.stringify({ resend }));
  }
  listDevices() {
    return this.signed("GET", `${this.m}/d`);
  }
  removeDevice(device) {
    return this.signed("DELETE", this.dev(device));
  }
  served(device, forDevice, id) {
    return this.signed("PUT", `${this.dev(device)}/served`, JSON.stringify({ for: forDevice, id }));
  }
  listFiles(device) {
    return this.signed("GET", this.file(device));
  }
  putFile(device, file, blob) {
    return this.signed("PUT", this.file(device, file), blob, undefined, true);
  }
  getFile(device, file) {
    return this.signed("GET", this.file(device, file), undefined, undefined, true);
  }
  savedFile(device, file) {
    return this.signed("PUT", this.file(device, file, "saved"));
  }
  wantFile(device, file) {
    return this.signed("PUT", this.file(device, file, "want"));
  }
  deleteFile(device, file) {
    return this.signed("DELETE", this.file(device, file));
  }
}

// src/pairing.ts
var ALPHA2 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
var REV2 = Object.create(null);
for (let i = 0;i < ALPHA2.length; i++)
  REV2[ALPHA2[i]] = i;
var VERSION = 1;
var FLAG_RELAY = 1;
var FLAG_LAN = 2;
var KEY_BYTES = 32;
var CHECK_BYTES = 4;
var MIN_CODE_CHARS = 61;
var te2 = new TextEncoder;
var td2 = new TextDecoder("utf-8", { fatal: true });
var LABEL = te2.encode("devsync/pair");

class PairingError extends Error {
  reason;
  constructor(reason, message) {
    super(message);
    this.reason = reason;
    this.name = "PairingError";
  }
}
function checkRelayUrl(url) {
  if (!isSecureBase(url))
    throw new PairingError("format", "relayUrl must be https (or loopback http) without userinfo");
}
var concat = (parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
var equalBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
async function checkOf(payload) {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", concat([LABEL, payload])));
  return digest.slice(0, CHECK_BYTES);
}
function lengthPrefixed(bytes, name) {
  if (bytes.length < 1 || bytes.length > 255)
    throw new PairingError("format", `${name} must be 1 to 255 bytes in UTF-8`);
  return concat([Uint8Array.of(bytes.length), bytes]);
}
function base32Encode(bytes) {
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8 | b) & 65535;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHA2[acc >> bits & 31];
    }
  }
  if (bits > 0)
    out += ALPHA2[acc << 5 - bits & 31];
  return out;
}
function base32Decode(s) {
  const out = new Uint8Array(Math.floor(s.length * 5 / 8));
  let acc = 0;
  let bits = 0;
  let o = 0;
  for (const ch of s) {
    acc = (acc << 5 | REV2[ch]) & 65535;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = acc >> bits & 255;
    }
  }
  return out;
}
async function encodePairing(p) {
  if (p.key.length !== KEY_BYTES)
    throw new PairingError("format", "key must be 32 bytes");
  const flags = (p.relayUrl !== undefined ? FLAG_RELAY : 0) | (p.lan !== undefined ? FLAG_LAN : 0);
  const parts = [Uint8Array.of(VERSION), p.key, Uint8Array.of(flags)];
  if (p.relayUrl !== undefined)
    parts.push(lengthPrefixed(te2.encode(p.relayUrl), "relayUrl"));
  if (p.lan !== undefined)
    parts.push(lengthPrefixed(te2.encode(p.lan), "lan"));
  const payload = concat(parts);
  const code = base32Encode(concat([payload, await checkOf(payload)]));
  return code.match(/.{1,4}/g).join("-");
}
async function decodePairing(code) {
  const s = code.replace(/[\s-]/g, "").toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1");
  for (const ch of s) {
    if (REV2[ch] === undefined)
      throw new PairingError("alphabet", `character ${JSON.stringify(ch)} is not in the recovery alphabet`);
  }
  if (s.length < MIN_CODE_CHARS)
    throw new PairingError("length", "code is too short");
  const bytes = base32Decode(s);
  if (base32Encode(bytes) !== s)
    throw new PairingError("length", "code is not canonical: wrong length or non-zero padding bits");
  const payload = bytes.subarray(0, bytes.length - CHECK_BYTES);
  const got = bytes.subarray(bytes.length - CHECK_BYTES);
  if (!equalBytes(got, await checkOf(payload)))
    throw new PairingError("checksum", "checksum does not match: the code was mistyped or damaged");
  return parsePayload(payload);
}
function parsePayload(p) {
  const fail = (msg) => {
    throw new PairingError("format", msg);
  };
  if (p[0] !== VERSION)
    fail(`unsupported pairing version ${p[0]}`);
  const key = p.slice(1, 1 + KEY_BYTES);
  const flags = p[1 + KEY_BYTES];
  if (flags & 252)
    fail("unknown flag bits are set");
  let pos = 2 + KEY_BYTES;
  const field = (name) => {
    const len = p[pos];
    if (len === undefined || len === 0 || pos + 1 + len > p.length)
      fail(`${name} length is invalid`);
    const bytes = p.subarray(pos + 1, pos + 1 + len);
    pos += 1 + len;
    try {
      return td2.decode(bytes);
    } catch {
      return fail(`${name} is not valid UTF-8`);
    }
  };
  const out = { key };
  if (flags & FLAG_RELAY) {
    out.relayUrl = field("relayUrl");
    checkRelayUrl(out.relayUrl);
  }
  if (flags & FLAG_LAN)
    out.lan = field("lan");
  if (pos !== p.length)
    fail("bytes follow the last field");
  return out;
}
// src/files.ts
async function upload(c, file) {
  if (!c.mayUpload())
    return "blocked";
  let bytes;
  try {
    bytes = await c.store.read(file);
  } catch {
    c.problem(file, "store");
    return "blocked";
  }
  if (!bytes)
    return "dropped";
  if (bytes.length > c.maxBytes) {
    c.tooLarge(file);
    return "dropped";
  }
  const blob = await encryptFile(c.keys, file, bytes);
  const r = await c.call(() => c.transport.putFile(c.device, file, blob));
  if (r.status === 200 || r.status === 201) {
    c.uploaded();
    return "stored";
  }
  const err = typeof r.body?.error === "string" ? r.body.error : "quota";
  if (c.untilSynced && r.status === 409 && err === "no_peer") {
    c.alone();
    return "blocked";
  }
  if (c.untilSynced && r.status === 507) {
    c.full(err);
    return "blocked";
  }
  if (r.status === 413) {
    c.tooLarge(file);
    return "dropped";
  }
  c.fail(r);
}
var ok = (c, r) => {
  if (r.status !== 200)
    c.fail(r);
};
async function sendFiles(c) {
  for (const file of c.queued("delete")) {
    ok(c, await c.call(() => c.transport.deleteFile(c.device, file)));
    await c.dequeue(file, "delete");
  }
  for (const file of c.queued("put")) {
    if (await upload(c, file) !== "blocked")
      await c.dequeue(file, "put");
  }
}
async function receiveFiles(c) {
  const list = await c.call(() => c.transport.listFiles(c.device));
  ok(c, list);
  const files = Array.isArray(list.body?.files) ? list.body.files : [];
  const wants = Array.isArray(list.body?.wants) ? list.body.wants : [];
  const wantedByMe = (file) => wants.some((w) => w.file === file && w.by.includes(c.device));
  const listed = new Set;
  let complete = true;
  const saved = async (file) => ok(c, await c.call(() => c.transport.savedFile(c.device, file)));
  const want = async (file) => {
    const r = await c.call(() => c.transport.wantFile(c.device, file));
    if (r.status === 507) {
      c.problem(file, "quota");
      complete = false;
    } else
      ok(c, r);
  };
  for (const f of files) {
    if (!FILE_ID_RE.test(f.file))
      continue;
    listed.add(f.file);
    const state = await c.store.state(f.file);
    if (state === "want") {
      const r = await c.call(() => c.transport.getFile(c.device, f.file));
      if (r.status === 404 && r.body?.error === "no_file") {
        complete = false;
        continue;
      }
      ok(c, r);
      const blob = r.body;
      if (!(blob instanceof Uint8Array) || blob.length !== f.size)
        c.fail({ status: 503, body: null });
      let bytes;
      try {
        bytes = await decryptFile(c.keys, f.file, blob);
      } catch {
        c.problem(f.file, "decrypt");
        ok(c, await c.call(() => c.transport.deleteFile(c.device, f.file)));
        await want(f.file);
        continue;
      }
      try {
        await c.store.write(f.file, bytes);
      } catch {
        c.problem(f.file, "store");
        complete = false;
        continue;
      }
      await saved(f.file);
    } else if ((state === "have" || state === "skip") && !f.saved && (c.untilSynced || wantedByMe(f.file))) {
      await saved(f.file);
    }
  }
  for (const file of await c.store.referenced()) {
    if (!FILE_ID_RE.test(file) || listed.has(file) || wantedByMe(file))
      continue;
    if (await c.store.state(file) === "want")
      await want(file);
  }
  for (const w of wants) {
    if (!FILE_ID_RE.test(w.file) || listed.has(w.file) || !w.by.some((d) => d !== c.device))
      continue;
    if (await c.store.state(w.file) !== "have")
      continue;
    const sent = await upload(c, w.file);
    if (sent === "blocked")
      complete = false;
    else if (sent === "stored")
      await c.dequeue(w.file, "put");
  }
  return complete;
}

// src/engine.ts
function reset(p, newDevice) {
  const ts = {};
  for (const id of Object.keys(p.transports))
    ts[id] = { cursor: null, repush: true };
  p.transports = ts;
  p.dseq = 0;
  p.outbox = { changes: [], envelopes: [] };
  if (p.files)
    p.files = p.files.filter((f) => f.op === "put").map((f) => ({ ...f, pending: Object.keys(ts) }));
  if (newDevice !== undefined)
    p.device = newDevice;
}

class MemoryStore {
  data = null;
  commits = 0;
  deltas = [];
  beforeCommit;
  async load() {
    return this.data === null ? null : JSON.parse(this.data);
  }
  async commit(p, delta) {
    this.beforeCommit?.(p);
    this.data = JSON.stringify(p);
    this.commits++;
    this.deltas.push(delta);
  }
}
function applyLocalWrite(p, schema, ops, wall) {
  const out = [];
  for (const op of ops) {
    assertWellFormed(op);
    const clk = tick(p.hlc, wall);
    const h = encodeHlc(clk.l, clk.c, p.device);
    const ch = buildChange(p.state, schema, p.device, h, op, p.vvSelf);
    if (!mergeChange(p.state, ch, schema))
      throw new TypeError("invalid change");
    p.hlc = clk;
    if (ch.vv)
      p.vvSelf = ch.vv[p.device];
    p.outbox.changes.push(ch);
    out.push(ch);
    const copy = supersededCopy(p.state, schema, op.coll, op.id, ch, h);
    if (copy) {
      mergeChange(p.state, copy, schema);
      p.outbox.changes.push(copy);
      out.push(copy);
    }
  }
  return out;
}
var MAX_FAILURES = 10;
var BACKOFF_START = 2000;
var BACKOFF_MAX = 300000;
var fileLimit = (t) => t.info?.fileMaxBytes === 0 ? 0 : t.limits?.fileMaxBytes ?? t.info?.fileMaxBytes ?? 0;
var BACKOFF_MAX_LAN = 60000;
var PAGE_LIMIT = 100;
var SNAPSHOT_AGE_MS = 86400000;
var SNAPSHOT_SINCE = 500;
var TRANSPORT_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

class Retryable extends Error {
  retryAfter;
  constructor(retryAfter) {
    super("retryable");
    this.retryAfter = retryAfter;
  }
}

class Fatal extends Error {
  events;
  constructor(events) {
    super("fatal");
    this.events = events;
  }
}
var enc2 = new TextEncoder;
var isObj3 = (x) => typeof x === "object" && x !== null && !Array.isArray(x);
function makeRuns(o) {
  const slots = o.transports ?? (o.transport ? [{ id: o.transport.lan ? "lan" : "relay", transport: o.transport }] : []);
  if (!slots.length)
    throw new Error("Engine needs a transport");
  const seen = new Set;
  for (const s of slots) {
    if (!TRANSPORT_ID_RE.test(s.id))
      throw new Error(`bad transport id: ${s.id}`);
    if (seen.has(s.id))
      throw new Error(`duplicate transport id: ${s.id}`);
    seen.add(s.id);
  }
  return slots.map((s) => ({ id: s.id, transport: s.transport, registered: false, failures: 0, stopped: false, nextAt: 0, snapshotBlockedUntil: 0, joined: false, peers: 0, devices: [], catchingUp: false, filesDirty: true }));
}
function withVvSelf(p) {
  if (typeof p.vvSelf !== "number")
    p.vvSelf = FORK_COUNTER_SEED;
  return p;
}

class Engine {
  o;
  p;
  schema;
  keys;
  runs;
  chain = Promise.resolve();
  cur = null;
  timer = null;
  visible = true;
  dirty = false;
  swapping = false;
  halted = false;
  warned = new Set;
  timers;
  constructor(o) {
    this.o = o;
    this.schema = o.schema ?? { collections: {} };
    this.keys = o.keys;
    this.runs = makeRuns(o);
    this.timers = o.timers ?? { set: (f, ms) => setTimeout(f, ms), clear: (h) => clearTimeout(h) };
  }
  static async create(o) {
    const e = new Engine(o);
    await e.init();
    return e;
  }
  async init() {
    const open = async () => {
      const loaded = await this.o.store.load();
      if (loaded) {
        this.p = withVvSelf(loaded);
        this.p.state = reviveState(loaded.state);
        if (this.o.device && this.o.device !== loaded.device)
          throw new Error("store belongs to another device id");
        if (this.reconcile(false))
          await this.o.store.commit(this.p, { source: "meta", records: [] });
      } else {
        this.p = {
          v: 2,
          device: this.o.device ?? generateDeviceId(),
          state: emptyState(),
          hlc: { l: 0, c: 0 },
          vvSelf: 0,
          dseq: 0,
          outbox: { changes: [], envelopes: [] },
          transports: {}
        };
        this.reconcile(true);
        await this.o.store.commit(this.p, { source: "meta", records: [] });
      }
    };
    if (this.o.txLock)
      await this.o.txLock(open);
    else
      await open();
  }
  reconcile(fresh) {
    const p = this.p;
    const ids = this.runs.map((r) => r.id);
    let changed = false;
    if (p.v === 1) {
      const v1 = p;
      const next = p;
      next.transports = { relay: { cursor: v1.cursor ?? null, repush: v1.repush === true } };
      for (const e of next.outbox.envelopes)
        e.pending = ["relay"];
      delete v1.cursor;
      delete v1.repush;
      next.v = 2;
      changed = true;
    }
    const ts = p.transports;
    const hasHistory = p.dseq > 0 || p.outbox.envelopes.length > 0 || Object.values(p.state.colls).some((c) => Object.keys(c).length > 0);
    for (const id of ids) {
      if (!ts[id]) {
        ts[id] = { cursor: null, repush: !fresh && hasHistory };
        changed = true;
      }
    }
    for (const id of Object.keys(ts)) {
      if (!ids.includes(id) && !ts[id].repush) {
        ts[id].repush = true;
        changed = true;
      }
    }
    const kept = p.outbox.envelopes.filter((e) => {
      const before = e.pending;
      e.pending = before.filter((id) => ids.includes(id));
      if (e.pending.length !== before.length)
        changed = true;
      return e.pending.length > 0;
    });
    if (kept.length !== p.outbox.envelopes.length)
      changed = true;
    p.outbox.envelopes = kept;
    if (p.files) {
      const jobs = p.files.map((f) => ({ ...f, pending: f.pending.filter((id) => ids.includes(id)) })).filter((f) => f.pending.length > 0);
      if (jobs.reduce((n, f) => n + f.pending.length, 0) !== p.files.reduce((n, f) => n + f.pending.length, 0))
        changed = true;
      p.files = jobs;
    }
    return changed;
  }
  get device() {
    return this.p.device;
  }
  get state() {
    return this.p.state;
  }
  get cursor() {
    return this.cursorOf(this.runs[0].id);
  }
  cursorOf(id) {
    return this.p.transports[id]?.cursor ?? null;
  }
  get pending() {
    return { changes: this.p.outbox.changes.length, envelopes: this.p.outbox.envelopes.length };
  }
  pendingFor(id) {
    return this.p.outbox.envelopes.filter((e) => e.pending.includes(id)).length;
  }
  get retiring() {
    return (this.p.retiring ?? []).map((r) => ({ ...r }));
  }
  get transportStatus() {
    return this.runs.map((r) => ({ id: r.id, stopped: r.stopped, failures: r.failures }));
  }
  get isStopped() {
    return this.runs.every((r) => r.stopped);
  }
  list(coll) {
    const recs = this.p.state.colls[coll];
    if (!recs)
      return [];
    const cs = collSchema(this.schema, coll);
    return Object.keys(recs).sort().filter((id) => isVisible(recs[id])).map((id) => ({ id, values: recordValues(recs[id], cs) }));
  }
  async write(op) {
    let out;
    await this.tx("local", (ctx) => {
      const made = applyLocalWrite(this.p, this.schema, [op], this.wall());
      for (const c of made)
        ctx.touch(c.coll, c.id);
      out = made[0];
    });
    this.notifyLocalWrite();
    return out;
  }
  notifyLocalWrite() {
    for (const t of this.runs)
      t.filesDirty = true;
    if (this.isStopped || this.swapping || this.halted)
      return;
    if (this.cur)
      this.dirty = true;
    else
      this.schedule(this.o.debounceMs ?? 1200);
  }
  start() {
    return this.kick();
  }
  kick(id) {
    if (this.halted)
      return Promise.resolve();
    const targets = id === undefined ? this.runs : this.runs.filter((r) => r.id === id);
    for (const t of targets) {
      if (t.stopped) {
        t.stopped = false;
        t.failures = 0;
        t.info = undefined;
        t.joined = false;
      }
      t.filesDirty = true;
      if (t.envFull)
        t.envFull.until = 0;
      if (t.fileFull)
        t.fileFull.until = 0;
    }
    return this.runCycle(targets.map((t) => t.id));
  }
  retry() {
    return this.kick();
  }
  limits(transport) {
    return this.runs.find((t) => t.id === transport)?.limits;
  }
  async addFile(file) {
    if (!FILE_ID_RE.test(file))
      throw new TypeError("bad file id");
    const bytes = await this.o.files?.read(file);
    if (!bytes)
      throw new Error("addFile: the file store does not have this file");
    const ids = this.runs.filter((t) => !t.info || bytes.length <= fileLimit(t)).map((t) => t.id);
    if (!ids.length) {
      if (this.runs.some((t) => fileLimit(t) > 0))
        this.emit({ type: "fileTooLarge", file });
      return false;
    }
    await this.queueFile({ file, op: "put", pending: ids });
    return true;
  }
  removeFile(file) {
    if (!FILE_ID_RE.test(file))
      return Promise.reject(new TypeError("bad file id"));
    return this.queueFile({ file, op: "delete", pending: this.runs.map((t) => t.id) });
  }
  async queueFile(job) {
    await this.tx("meta", () => {
      this.p.files = [...(this.p.files ?? []).filter((f) => f.file !== job.file), job];
    });
    this.notifyLocalWrite();
  }
  pendingFiles(id) {
    return (this.p.files ?? []).filter((f) => f.op === "put" && f.pending.includes(id)).map((f) => f.file);
  }
  devicesOf(id = this.runs[0].id) {
    return (this.runs.find((t) => t.id === id)?.devices ?? []).map((d) => ({ ...d }));
  }
  async listDevices(id = this.runs[0].id) {
    const r = await this.runs.find((t) => t.id === id)?.transport.listDevices?.();
    if (!r || r.status !== 200 || !Array.isArray(r.body?.devices))
      throw new Error(`cannot list devices (${r?.status ?? "unsupported"})`);
    return r.body.devices;
  }
  async removeDevice(device, id = this.runs[0].id) {
    const r = await this.runs.find((t) => t.id === id)?.transport.removeDevice?.(device);
    if (!r || r.status !== 200)
      throw new Error(`cannot remove device (${r?.status ?? "unsupported"})`);
  }
  async whenIdle() {
    while (this.cur)
      await this.cur;
  }
  stop() {
    for (const t of this.runs)
      t.stopped = true;
    this.clearTimer();
    for (const t of this.runs)
      this.emit({ type: "status", transport: t.id, state: "stopped" });
  }
  setVisible(v) {
    const was = this.visible;
    this.visible = v;
    if (!v)
      this.clearTimer();
    else if (!was && !this.isStopped && !this.cur)
      this.kick();
  }
  rotate(next) {
    return this.swapKeys(next, true);
  }
  repairInPlace(next) {
    return this.swapKeys(next, false);
  }
  async swapKeys(next, retire) {
    if (this.halted)
      throw new Error("rotation outcome unknown: restart the app");
    const runs = makeRuns(next);
    let old = [];
    if (retire) {
      const authKey = this.keys.authKey;
      if (!authKey)
        throw new Error("rotate needs keys.authKey of the current key");
      if (next.keys.mailboxId === this.keys.mailboxId)
        throw new Error("rotate needs a new key (same mailbox)");
      old = this.runs.map((t) => ({ transport: t.id, mailboxId: this.keys.mailboxId, authKey, endpoint: t.transport.endpoint }));
    }
    this.swapping = true;
    this.clearTimer();
    try {
      await this.whenIdle();
      await this.tx("meta", () => {
        if (old.length)
          this.p.retiring = [...this.p.retiring ?? [], ...old];
        reset(this.p);
        for (const r of runs)
          this.p.transports[r.id] ??= { cursor: null, repush: true };
      });
      try {
        await next.persistKeys?.();
      } catch (e) {
        this.halted = true;
        this.stop();
        this.emit({ type: "rotationUnknown" });
        throw e;
      }
      this.keys = next.keys;
      this.runs = runs;
      await next.registerLocal?.();
    } finally {
      this.swapping = false;
    }
    await this.kick();
  }
  wall() {
    return (this.o.now ?? Date.now)();
  }
  emit(e) {
    try {
      this.o.onEvent?.(e);
    } catch {}
  }
  clearTimer() {
    if (this.timer !== null)
      this.timers.clear(this.timer);
    this.timer = null;
  }
  schedule(ms, ids) {
    this.clearTimer();
    this.timer = this.timers.set(() => {
      this.timer = null;
      this.runCycle(ids);
    }, ms);
  }
  armNext() {
    const wall = this.wall();
    let best = Infinity;
    const due = [];
    for (const t of this.runs) {
      if (t.stopped)
        continue;
      const d = Math.max(0, t.nextAt - wall);
      if (d === Infinity)
        continue;
      due.push([t, d]);
      best = Math.min(best, d);
    }
    if (best === Infinity)
      return;
    this.schedule(best, due.filter(([, d]) => d === best).map(([t]) => t.id));
  }
  runCycle(only) {
    if (this.swapping || this.halted)
      return Promise.resolve();
    if (this.cur) {
      this.dirty = true;
      return this.cur;
    }
    this.clearTimer();
    this.cur = (async () => {
      this.dirty = false;
      const wall = this.wall();
      const targets = this.runs.filter((t) => !t.stopped && (only ? only.includes(t.id) : t.failures === 0 || wall >= t.nextAt));
      for (const t of targets)
        this.emit({ type: "status", transport: t.id, state: "syncing" });
      try {
        const body = async () => {
          await Promise.all(targets.map((t) => this.syncOne(t)));
        };
        await (this.o.lock ? this.o.lock(body) : body());
      } catch (e) {
        for (const t of targets)
          this.onFailure(t, e);
      } finally {
        this.cur = null;
      }
      if (this.dirty)
        this.schedule(this.o.debounceMs ?? 1200);
      else
        this.armNext();
    })();
    return this.cur;
  }
  async syncOne(t) {
    try {
      await this.cycleBody(t);
      t.failures = 0;
      t.nextAt = this.visible ? this.wall() + (this.o.pollMs ?? 1e4) : Infinity;
      for (const f of [t.envFull, t.fileFull])
        if (this.visible && f && f.until > this.wall())
          t.nextAt = Math.min(t.nextAt, f.until);
      this.emit({ type: "status", transport: t.id, state: "idle" });
    } catch (e) {
      this.onFailure(t, e);
    }
  }
  onFailure(t, e) {
    if (e instanceof Fatal) {
      t.stopped = true;
      for (const ev of e.events)
        this.emit(ev);
      this.emit({ type: "status", transport: t.id, state: "stopped" });
      return;
    }
    t.failures++;
    const patient = t.transport.lan || t.transport.mayBeAway;
    if (!patient && t.failures >= MAX_FAILURES) {
      t.stopped = true;
      this.emit({ type: "status", transport: t.id, state: "stopped", failures: t.failures });
      return;
    }
    let delay = Math.min(BACKOFF_START * 2 ** Math.min(t.failures - 1, 30), patient ? BACKOFF_MAX_LAN : BACKOFF_MAX);
    if (e instanceof Retryable && e.retryAfter !== undefined)
      delay = Math.max(delay, Math.min(Math.max(e.retryAfter, 0), 86400) * 1000);
    t.nextAt = this.wall() + delay;
    this.emit({ type: "status", transport: t.id, state: "backoff", failures: t.failures, delayMs: delay });
  }
  fail(t, r) {
    const err = typeof r.body?.error === "string" ? r.body.error : "unknown";
    if (r.status === 404 && err === "no_mailbox")
      throw new Fatal([{ type: "mailboxGone", transport: t.id }]);
    if (r.status === 507)
      throw new Fatal([{ type: "error", transport: t.id, status: 507, error: err === "unknown" ? "quota" : err }]);
    if (r.status === 429 || r.status >= 500)
      throw new Retryable(r.retryAfter);
    throw new Fatal([{ type: "error", transport: t.id, status: r.status, error: err }]);
  }
  tx(source, fn) {
    const body = async () => {
      const touched = new Map;
      const events = [];
      const ctx = {
        touch: (coll, id) => {
          touched.set(coll + "\x00" + id, [coll, id]);
        },
        event: (e) => {
          events.push(e);
        },
        get records() {
          return [...touched.values()];
        }
      };
      try {
        if (this.o.txLock)
          await this.reload();
        const r = await fn(ctx);
        await this.o.store.commit(this.p, { source, records: ctx.records });
        for (const e of events)
          this.emit(e);
        if (touched.size)
          for (const t of this.runs)
            t.filesDirty = true;
        if (touched.size)
          this.emit({ type: "applied", records: ctx.records, source: source === "local" ? "local" : "remote" });
        return r;
      } catch (e) {
        await this.reload();
        throw e;
      }
    };
    const run = () => this.o.txLock ? this.o.txLock(body) : body();
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => {
      return;
    });
    return next;
  }
  async reload() {
    const q = await this.o.store.load();
    if (q) {
      this.p = withVvSelf(q);
      this.p.state = reviveState(q.state);
      this.reconcile(false);
    }
  }
  ps(t) {
    const ts = this.p.transports;
    return ts[t.id] ??= { cursor: null, repush: false };
  }
  async cycleBody(t) {
    const { untilSynced } = await this.readInfo(t);
    if (!t.registered && !t.transport.lan) {
      if (!untilSynced || this.ps(t).cursor === null) {
        const r = await t.transport.register();
        if (r.status !== 200 && r.status !== 201)
          this.fail(t, r);
      }
      t.registered = true;
    }
    if (untilSynced) {
      if (!t.joined)
        await this.join(t, this.needsAll(t));
      await this.retire(t);
    }
    const alone = () => untilSynced && t.peers < 2;
    if (!alone())
      await this.push(t);
    let last = await this.pullPages(t);
    if (untilSynced && this.ps(t).unasked && !alone())
      await this.join(t, true);
    if (this.ps(t).repush && !alone()) {
      await this.tx("meta", async (ctx) => {
        const held = await this.packInto(ctx, stateToChanges(this.p.state), [t.id]);
        const queued = new Set(this.p.outbox.changes.map((c) => JSON.stringify(c)));
        for (const ch of held)
          if (!queued.has(JSON.stringify(ch)))
            this.p.outbox.changes.push(ch);
        this.ps(t).repush = false;
        for (const q of this.ps(t).requests ?? [])
          q.packed = true;
      });
      if (!untilSynced)
        await this.push(t);
    }
    if (untilSynced) {
      if (!alone() && await this.push(t) > 0)
        last = await this.pullPages(t);
      await this.serve(t);
    } else {
      const snapshot = await this.refreshSnapshot(t, last, false);
      if (snapshot && !this.ps(t).repush && this.pendingFor(t.id) === 0)
        await this.retire(t);
    }
    await this.syncFiles(t, untilSynced, fileLimit(t));
  }
  async readInfo(t) {
    if (t.info)
      return t.info;
    if (!t.transport.info)
      return t.info = { untilSynced: false, fileMaxBytes: 0 };
    const r = await t.transport.info();
    if (r.status === 403)
      this.fail(t, r);
    if (r.status !== 200 || !isObj3(r.body))
      throw new Retryable(r.retryAfter);
    const { delivery, fileMaxBytes } = r.body;
    if (delivery !== undefined && delivery !== "retain" && delivery !== "until-synced")
      throw new Retryable;
    const untilSynced = delivery === "until-synced";
    if (untilSynced && !t.transport.joinDevice)
      throw new Fatal([{ type: "error", transport: t.id, status: 0, error: "unsupported_delivery" }]);
    const max = delivery !== undefined && t.transport.listFiles && typeof fileMaxBytes === "number" ? fileMaxBytes : 0;
    return t.info = { untilSynced, fileMaxBytes: max };
  }
  async join(t, resend) {
    const r = await t.transport.joinDevice(this.p.device, resend);
    if (r.status !== 200 && r.status !== 201)
      this.fail(t, r);
    t.joined = true;
    t.peers = typeof r.body?.devices === "number" ? r.body.devices : 0;
    t.filesDirty = true;
    if (resend && this.ps(t).unasked === true !== t.peers < 2) {
      await this.tx("meta", () => {
        if (t.peers < 2)
          this.ps(t).unasked = true;
        else
          delete this.ps(t).unasked;
      });
    }
  }
  needsAll(t) {
    const s = this.ps(t);
    return s.cursor === null || s.unasked === true;
  }
  async asMember(t, fn) {
    let r = await fn();
    if (t.info?.untilSynced && r.status === 409 && r.body?.error === "not_joined") {
      await this.join(t, this.needsAll(t));
      r = await fn();
    }
    return r;
  }
  async serve(t) {
    if (this.ps(t).repush || this.pendingFor(t.id) > 0)
      return;
    for (const q of (this.ps(t).requests ?? []).filter((x) => x.packed)) {
      const r = await this.asMember(t, () => t.transport.served(this.p.device, q.for, q.id));
      if (r.status !== 200)
        this.fail(t, r);
      await this.tx("meta", () => {
        const s = this.ps(t);
        s.requests = (s.requests ?? []).filter((x) => x.for !== q.for || x.id !== q.id);
      });
    }
  }
  async syncFiles(t, untilSynced, maxBytes) {
    const store = this.o.files;
    const dequeue = async (file, op) => {
      await this.tx("meta", () => {
        for (const f of this.p.files ?? [])
          if (f.file === file && f.op === op)
            f.pending = f.pending.filter((id) => id !== t.id);
        this.p.files = (this.p.files ?? []).filter((f) => f.pending.length > 0);
      });
    };
    const queued = (op) => (this.p.files ?? []).filter((f) => f.op === op && f.pending.includes(t.id)).map((f) => f.file);
    if (maxBytes <= 0) {
      for (const op of ["put", "delete"])
        for (const file of queued(op))
          await dequeue(file, op);
      return;
    }
    if (!store)
      return;
    const c = {
      transport: t.transport,
      device: this.p.device,
      keys: this.keys,
      store,
      maxBytes,
      untilSynced,
      queued,
      dequeue,
      call: (fn) => this.asMember(t, fn),
      fail: (r) => this.fail(t, r),
      mayUpload: () => !(untilSynced && t.peers < 2) && !this.isFull(t.fileFull),
      alone: () => {
        t.peers = 1;
      },
      full: (error) => {
        t.fileFull = this.pause(t, t.fileFull, error);
      },
      uploaded: () => {
        t.fileFull = undefined;
      },
      tooLarge: (file) => this.emit({ type: "fileTooLarge", file, transport: t.id }),
      problem: (file, error) => this.emit({ type: "fileError", file, transport: t.id, error })
    };
    await sendFiles(c);
    if (!t.filesDirty && t.filesRev === t.listedRev)
      return;
    const rev = t.filesRev;
    t.filesDirty = false;
    let complete = false;
    try {
      complete = await receiveFiles(c);
    } finally {
      if (!complete)
        t.filesDirty = true;
    }
    t.listedRev = rev;
  }
  isFull(p) {
    return p !== undefined && this.wall() < p.until;
  }
  pause(t, was, error) {
    if (!was)
      this.emit({ type: "error", transport: t.id, status: 507, error });
    const delay = was ? Math.min(was.delay * 2, BACKOFF_MAX_LAN) : BACKOFF_START;
    return { delay, until: this.wall() + delay };
  }
  nextEnv(t) {
    const e = this.p.outbox.envelopes.find((x) => x.pending.includes(t.id));
    return e ? { dseq: e.dseq, body: e.body } : undefined;
  }
  async push(t) {
    const untilSynced = t.info?.untilSynced === true;
    let sent = 0;
    for (;; ) {
      if (this.isFull(t.envFull))
        return sent;
      let env = this.nextEnv(t);
      if (!env) {
        await this.pack();
        env = this.nextEnv(t);
      }
      if (!env)
        return sent;
      const { dseq, body } = env;
      const r = await this.asMember(t, () => t.transport.putEnvelope(this.p.device, dseq, body));
      if (r.status === 200 || r.status === 201) {
        sent++;
        t.envFull = undefined;
        await this.tx("meta", () => {
          const e = this.p.outbox.envelopes.find((x) => x.dseq === env.dseq);
          if (!e)
            return;
          e.pending = e.pending.filter((id) => id !== t.id);
          if (e.pending.length === 0)
            this.p.outbox.envelopes = this.p.outbox.envelopes.filter((x) => x !== e);
        });
      } else if (r.status === 409 && r.body?.error === "slot_taken") {
        await this.redseq(env.dseq);
      } else if (untilSynced && r.status === 409 && r.body?.error === "no_peer") {
        t.peers = 1;
        return sent;
      } else if (untilSynced && r.status === 507) {
        t.envFull = this.pause(t, t.envFull, typeof r.body?.error === "string" ? r.body.error : "quota");
        return sent;
      } else
        this.fail(t, r);
    }
  }
  async pack() {
    await this.tx("meta", async (ctx) => {
      const pending = this.p.outbox.changes;
      if (!pending.length)
        return;
      this.p.outbox.changes = await this.packInto(ctx, pending, this.runs.map((r) => r.id));
    });
  }
  async packInto(ctx, pending, targets) {
    const held = [];
    const batches = [];
    let batch = [];
    let size = 0;
    const base = '{"v":1,"changes":[]}'.length;
    const fits = (bytes) => envelopeSize(this.p.device, this.p.dseq + batches.length + 1, bytes) <= ENVELOPE_MAX_BYTES;
    for (const ch of pending) {
      const cb = enc2.encode(JSON.stringify(ch)).length;
      if (!fits(base + cb)) {
        const wk = ch.coll + "|" + ch.id + "|" + changeHlcs(ch).join(",");
        if (!this.warned.has(wk)) {
          this.warned.add(wk);
          ctx.event({ type: "tooLarge", coll: ch.coll, id: ch.id });
        }
        held.push(ch);
        continue;
      }
      if (batch.length && !fits(size + cb + 1)) {
        batches.push(batch);
        batch = [];
      }
      size = batch.length ? size + cb + 1 : base + cb;
      batch.push(ch);
    }
    if (batch.length)
      batches.push(batch);
    for (const b of batches) {
      const dseq = this.p.dseq + 1;
      const body = await encryptEnvelope(this.keys, this.p.device, dseq, JSON.stringify({ v: 1, changes: b }));
      this.p.dseq = dseq;
      this.p.outbox.envelopes.push({ dseq, body, pending: [...targets] });
    }
    return held;
  }
  async redseq(oldDseq) {
    await this.tx("meta", async () => {
      const i = this.p.outbox.envelopes.findIndex((e) => e.dseq === oldDseq);
      if (i < 0)
        return;
      const old = this.p.outbox.envelopes[i];
      const plain = await decryptEnvelope(this.keys, old.body);
      const dseq = Math.max(this.p.dseq, oldDseq) + 1;
      const body = await encryptEnvelope(this.keys, this.p.device, dseq, plain);
      this.p.dseq = dseq;
      this.p.outbox.envelopes[i] = { dseq, body, pending: old.pending };
    });
  }
  async pullPages(t) {
    let gaps = 0;
    for (;; ) {
      const after = this.ps(t).cursor;
      const untilSynced = t.info?.untilSynced === true;
      const named = untilSynced || this.o.files !== undefined && (t.info?.fileMaxBytes ?? 0) > 0;
      const r = await this.asMember(t, () => t.transport.getPage(after, PAGE_LIMIT, named ? this.p.device : undefined));
      if (r.status !== 200)
        this.fail(t, r);
      const page = r.body;
      if (!isObj3(page) || !Array.isArray(page.envelopes) || typeof page.cursor !== "string" || !CURSOR_RE.test(page.cursor)) {
        throw new Retryable;
      }
      if (typeof page.now === "number") {
        const off = page.now - this.wall();
        if (Math.abs(off) > 300000)
          this.emit({ type: "clock", offsetMs: off });
      }
      if (page.gap === true) {
        if (++gaps > 2)
          throw new Retryable;
        if (untilSynced)
          await this.skipGap(t, page, after);
        else
          await this.catchUp(t, page);
        continue;
      }
      await this.applyPage(t, page, after);
      this.heard(t, page);
      if (!page.more && !(untilSynced && page.envelopes.length))
        return page;
      if (page.cursor === after)
        throw new Retryable;
    }
  }
  async applyPage(t, page, after) {
    await this.tx("remote", async (ctx) => {
      if (this.ps(t).cursor !== after)
        throw new Retryable;
      const hlcs = [];
      for (const env of page.envelopes) {
        let parsed;
        try {
          parsed = parseWireJson(await decryptEnvelope(this.keys, env));
          if (!isObj3(parsed) || parsed.v !== 1 || !Array.isArray(parsed.changes))
            throw new Error("bad batch");
        } catch {
          const e = isObj3(env) ? env : {};
          ctx.event({ type: "undecryptable", device: e.device, dseq: e.dseq });
          continue;
        }
        for (const raw of parsed.changes) {
          const ch = mergeChange(this.p.state, raw, this.schema);
          if (!ch) {
            ctx.event({ type: "badChange", ...isObj3(raw) && typeof raw.coll === "string" ? { coll: raw.coll } : {}, ...isObj3(raw) && typeof raw.id === "string" ? { id: raw.id } : {} });
            continue;
          }
          for (const h of changeHlcs(ch))
            hlcs.push(h);
          ctx.touch(ch.coll, ch.id);
        }
      }
      await this.finishMerge(hlcs, ctx);
      this.ps(t).cursor = page.cursor;
      if (t.info?.untilSynced)
        this.takeRequests(t, page.resend);
    });
  }
  takeRequests(t, resend) {
    if (!Array.isArray(resend))
      return;
    const s = this.ps(t);
    for (const q of resend) {
      if (!isObj3(q) || typeof q.for !== "string" || !DEVICE_RE.test(q.for) || !Number.isSafeInteger(q.id))
        continue;
      if (s.requests?.some((x) => x.for === q.for && x.id === q.id))
        continue;
      (s.requests ??= []).push({ for: q.for, id: q.id, packed: false });
      s.repush = true;
    }
  }
  heard(t, page) {
    if (typeof page.filesRev === "number")
      t.filesRev = page.filesRev;
    const l = page.limits;
    t.limits = isObj3(l) && typeof l.plan === "string" && typeof l.fileMaxBytes === "number" && typeof l.waitingMaxBytes === "number" ? { plan: l.plan, fileMaxBytes: l.fileMaxBytes, waitingMaxBytes: l.waitingMaxBytes } : undefined;
    if (!t.info?.untilSynced || !Array.isArray(page.devices))
      return;
    const key = () => JSON.stringify([t.devices.map((d) => [d.device, d.pending]), t.catchingUp]);
    const before = key();
    t.devices = page.devices;
    t.catchingUp = page.catchingUp === true;
    t.peers = t.devices.length;
    if (key() !== before)
      this.emit({ type: "devices", transport: t.id, devices: this.devicesOf(t.id), catchingUp: t.catchingUp });
  }
  async skipGap(t, page, after) {
    if (typeof page.oldest !== "string" || !CURSOR_RE.test(page.oldest) || page.oldest === after)
      throw new Retryable;
    if (after !== null)
      await this.join(t, true);
    await this.tx("meta", () => {
      if (this.ps(t).cursor !== after)
        throw new Retryable;
      this.ps(t).cursor = page.oldest;
    });
  }
  async finishMerge(hlcs, ctx) {
    const rc = receive(this.p.hlc, this.wall(), hlcs);
    this.p.hlc = rc.clock;
    if (rc.skew)
      ctx.event({ type: "skew", device: rc.skew.device, aheadMs: rc.skew.aheadMs });
    for (const c of await detectForks(this.p.state, this.schema, ctx.records)) {
      if (mergeChange(this.p.state, c, this.schema)) {
        this.p.outbox.changes.push(c);
        ctx.touch(c.coll, c.id);
      }
    }
  }
  async catchUp(t, gapPage) {
    const r = await t.transport.getSnapshot();
    const before = [];
    let done = false;
    if (r.status === 200) {
      let snap = null;
      try {
        const d = await decryptSnapshot(this.keys, r.body);
        const json = parseWireJson(d.plaintext);
        if (!isObj3(json) || json.v !== 1 || !isObj3(json.colls))
          throw new Error("bad snapshot");
        snap = { cursor: d.cursor, json };
      } catch {
        before.push({ type: "undecryptable", snapshot: true });
      }
      if (snap) {
        await this.tx("remote", async (ctx) => {
          const hlcs = [];
          for (const raw of stateToChanges(reviveState(snap.json))) {
            const ch = mergeChange(this.p.state, raw, this.schema);
            if (!ch)
              continue;
            for (const h of changeHlcs(ch))
              hlcs.push(h);
            ctx.touch(ch.coll, ch.id);
          }
          await this.finishMerge(hlcs, ctx);
          this.ps(t).cursor = snap.cursor;
        });
        done = true;
      }
    } else if (!(r.status === 404 && r.body?.error === "no_snapshot")) {
      this.fail(t, r);
    }
    if (!done) {
      await this.tx("meta", () => {
        const s = this.ps(t);
        s.cursor = gapPage.oldest;
        s.repush = true;
      });
    }
    for (const e of before)
      this.emit(e);
  }
  async refreshSnapshot(t, last, retried) {
    if (!last || this.ps(t).cursor === null || this.wall() < t.snapshotBlockedUntil)
      return false;
    const now = typeof last.now === "number" ? last.now : this.wall();
    const needs = last.snapshotAt == null || typeof last.snapshotAt === "number" && now - last.snapshotAt >= SNAPSHOT_AGE_MS || typeof last.sinceSnapshot === "number" && last.sinceSnapshot > SNAPSHOT_SINCE;
    if (!needs)
      return true;
    const body = await encryptSnapshot(this.keys, this.ps(t).cursor, canonicalState(this.p.state));
    const r = await t.transport.putSnapshot(body);
    if (r.status === 200)
      return true;
    const err = r.body?.error;
    if (r.status === 409 && err === "snapshot_older")
      return true;
    if (r.status === 409 && err === "stale_snapshot") {
      if (retried)
        return false;
      return this.refreshSnapshot(t, await this.pullPages(t), true);
    }
    if (r.status === 400 || r.status === 409 || r.status === 413) {
      t.snapshotBlockedUntil = this.wall() + 3600000;
      this.emit({ type: "error", transport: t.id, status: r.status, error: typeof err === "string" ? err : "snapshot" });
      return false;
    }
    this.fail(t, r);
  }
  async retire(t) {
    const mine = (this.p.retiring ?? []).filter((r) => r.transport === t.id);
    if (!mine.length || !t.transport.deleteOldMailbox)
      return;
    const done = [];
    for (const r of mine) {
      if (r.mailboxId === this.keys.mailboxId) {
        done.push(r);
        continue;
      }
      if (!r.endpoint || !t.transport.endpoint || r.endpoint !== t.transport.endpoint) {
        const wk = `retire-endpoint|${t.id}|${r.mailboxId}`;
        if (!this.warned.has(wk)) {
          this.warned.add(wk);
          this.emit({ type: "error", transport: t.id, status: 0, error: "retire_endpoint" });
        }
        continue;
      }
      let resp;
      try {
        resp = await t.transport.deleteOldMailbox(r.mailboxId, r.authKey);
      } catch {
        continue;
      }
      if (resp.status === 200 || resp.status === 404 && resp.body?.error === "no_mailbox")
        done.push(r);
      else if (resp.status !== 429 && resp.status < 500) {
        const err = resp.status === 401 ? "retire_auth" : typeof resp.body?.error === "string" ? resp.body.error : "retire";
        const wk = `retire|${t.id}|${r.mailboxId}|${resp.status}`;
        if (!this.warned.has(wk)) {
          this.warned.add(wk);
          this.emit({ type: "error", transport: t.id, status: resp.status, error: err });
        }
      }
    }
    if (!done.length)
      return;
    await this.tx("meta", () => {
      this.p.retiring = (this.p.retiring ?? []).filter((r) => !done.some((d) => d.transport === r.transport && d.mailboxId === r.mailboxId));
    });
  }
}
return { "CURSOR_RE": CURSOR_RE, "DEVICE_RE": DEVICE_RE, "ENVELOPE_MAX_BYTES": ENVELOPE_MAX_BYTES, "Engine": Engine, "FILE_ID_RE": FILE_ID_RE, "FILE_OVERHEAD": FILE_OVERHEAD, "FORK_COUNTER_SEED": FORK_COUNTER_SEED, "HLC_RE": HLC_RE, "MAX_FAILURES": MAX_FAILURES, "MAX_RETRY_AFTER_S": MAX_RETRY_AFTER_S, "MemoryStore": MemoryStore, "PairingError": PairingError, "RelayClient": RelayClient, "SKEW_MS": SKEW_MS, "applyLocalWrite": applyLocalWrite, "b64urlDecode": b64urlDecode, "b64urlEncode": b64urlEncode, "buildChange": buildChange, "canonicalJson": canonicalJson, "canonicalRequest": canonicalRequest, "canonicalState": canonicalState, "changeHlcs": changeHlcs, "collSchema": collSchema, "conflictTitle": conflictTitle, "copyId": copyId, "copyIdSync": copyIdSync, "decodePairing": decodePairing, "decryptEnvelope": decryptEnvelope, "decryptFile": decryptFile, "decryptSnapshot": decryptSnapshot, "deriveKeys": deriveKeys, "detectForks": detectForks, "emptyState": emptyState, "encodeHlc": encodeHlc, "encodePairing": encodePairing, "encryptEnvelope": encryptEnvelope, "encryptFile": encryptFile, "encryptSnapshot": encryptSnapshot, "envelopeAad": envelopeAad, "envelopeSize": envelopeSize, "fileAad": fileAad, "generateDeviceId": generateDeviceId, "generateFileId": generateFileId, "generateLibraryKey": generateLibraryKey, "hex": hex, "hlcDevice": hlcDevice, "hlcPhysical": hlcPhysical, "importEncKey": importEncKey, "importHmacKey": importHmacKey, "isHlc": isHlc, "isSecureBase": isSecureBase, "isVisible": isVisible, "mergeChange": mergeChange, "nextVv": nextVv, "normaliseEndpoint": normaliseEndpoint, "open": open, "randomBytes": randomBytes, "receive": receive, "recordValues": recordValues, "registerValue": registerValue, "reset": reset, "reviveState": reviveState, "seal": seal, "sha256b64": sha256b64, "signRequest": signRequest, "snapshotAad": snapshotAad, "stateToChanges": stateToChanges, "supersededCopy": supersededCopy, "tick": tick, "unhex": unhex, "validateChange": validateChange, "vvEqual": vvEqual, "vvLeq": vvLeq, "vvLt": vvLt };
});
