import Foundation
import Capacitor
import CryptoKit
import UIKit
import UniformTypeIdentifiers

/// NoetTransfer (plan §10): the attachment mirror + chunked uploads.
///
/// Mirror files live in `Library/Application Support/noet/atts/<id>__<safe>` (not Caches:
/// purgeable; not Documents: user-visible). Downloads run on a BACKGROUND URLSession
/// (`online.noet.app.mirror`) driven by this engine's own persisted queue
/// (`noet/transfer-queue.json`), refilled natively on every task completion — the mirror
/// keeps going while the webview is suspended.
///
/// RESUME is segment-based and does not depend on iOS resumeData (which a force-quit or
/// `simctl terminate` never produces): a file larger than one segment (8 MB) is fetched as
/// `Range: bytes=a-b` + `If-Range: <ETag>` requests appended to `parts/<file>.part`. The
/// part's size IS the resume offset, durable across kills, so a relaunch re-requests from
/// there (206) and completed bytes/files are never fetched again. Worst-case waste per
/// interruption is one segment (≤ 4.6 % of a 176 MB blob). If the blob changed on the server,
/// If-Range makes it answer 200 with the whole file, which replaces the part.
///
/// INTEGRITY: every finished file is streamed through SHA-256 and compared with the
/// manifest value; a null manifest hash is size-checked and the computed hash is reported
/// so JS can re-check once the server has hashed it. A mismatch deletes the bytes and
/// retries (3 integrity failures -> `failed`).
///
/// DISK: before each submit, `volumeAvailableCapacityForImportantUsage` minus the bytes
/// still owed to in-flight files must stay above the reserve, max(1 GB, 5 % of the volume)
/// (test builds may override). Otherwise the mirror pauses with `pausedReason = "disk"`
/// and rechecks every 10 s.
///
/// BACKUP: mirror files are excluded from iCloud backup as soon as they are verified;
/// locally created files only after their upload succeeds.
struct TItem: Codable {
    var file: String
    var path: String
    var size: Int64
    var sha256: String?          // manifest hash (nil = server has not hashed it yet)
    var priority: Int
    var state: String            // queued | active | done | failed | missing | auth
    var attempts: Int = 0        // integrity failures
    var errs: Int = 0            // consecutive transient failures (backoff)
    var nextAt: Double = 0
    var bytes: Int64 = 0         // bytes in the .part file (= resume offset)
    var fetched: Int64 = 0       // body bytes received over the network, all attempts
    var etag: String?
    var lastError: String?
    var gotSha: String?          // hash computed on the device
    var doneAt: Double?
}

struct TConfig: Codable {
    var base: String = ""
    var ticket: String?
    var cellular: Bool = true            // the owner 2026-09-23: Wi-Fi AND cellular by default
    var reserveBytes: Int64?             // test override of the disk reserve
    var pullOnly: Bool = false
    var maxActive: Int = 24
    var segment: Int64 = 8 * 1_048_576
    var paused: Bool = false
}

final class NoetTransferEngine: NSObject, URLSessionDownloadDelegate {
    static let shared = NoetTransferEngine()
    static let sessionId = "online.noet.app.mirror"

    let q = DispatchQueue(label: "online.noet.app.transfer")
    let root: URL, atts: URL, parts: URL, queueFile: URL, cfgFile: URL
    var items: [String: TItem] = [:]
    var cfg = TConfig()
    var headers: [String: String] = [:]      // bearer (pull-only builds) — never persisted
    var ready = false
    var pausedReason: String?
    var tasks: [String: URLSessionDownloadTask] = [:]
    var inflight: [String: Int64] = [:]      // bytes written so far by the running task
    var emit: ((String, [String: Any]) -> Void)?
    var bgCompletion: (() -> Void)?
    var session: URLSession!
    private var saveScheduled = false, pumpScheduledAt = 0.0, lastProgress = 0.0

    override init() {
        let fm = FileManager.default
        let support = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        root = support.appendingPathComponent("noet", isDirectory: true)
        atts = root.appendingPathComponent("atts", isDirectory: true)
        parts = root.appendingPathComponent("parts", isDirectory: true)
        queueFile = root.appendingPathComponent("transfer-queue.json")
        cfgFile = root.appendingPathComponent("transfer-config.json")
        super.init()
        try? fm.createDirectory(at: atts, withIntermediateDirectories: true)
        try? fm.createDirectory(at: parts, withIntermediateDirectories: true)
        var p = parts; NoetTransferEngine.exclude(&p, true)     // partial bytes are never backed up
        if let d = try? Data(contentsOf: queueFile), let v = try? JSONDecoder().decode([String: TItem].self, from: d) { items = v }
        if let d = try? Data(contentsOf: cfgFile), let v = try? JSONDecoder().decode(TConfig.self, from: d) { cfg = v }
        let conf = URLSessionConfiguration.background(withIdentifier: NoetTransferEngine.sessionId)
        conf.sessionSendsLaunchEvents = true
        conf.isDiscretionary = false
        conf.httpMaximumConnectionsPerHost = 3
        conf.timeoutIntervalForResource = 7 * 24 * 3600
        conf.timeoutIntervalForRequest = 60
        let oq = OperationQueue()
        oq.maxConcurrentOperationCount = 1
        oq.underlyingQueue = q
        session = URLSession(configuration: conf, delegate: self, delegateQueue: oq)
        // tasks the system kept running across our death belong to the queue again
        session.getAllTasks { all in self.q.async { self.reconcile(all) } }
    }

    // MARK: helpers

    static func exclude(_ url: inout URL, _ on: Bool) {
        var v = URLResourceValues(); v.isExcludedFromBackup = on
        try? url.setResourceValues(v)
    }
    static func size(_ u: URL) -> Int64 {
        ((try? FileManager.default.attributesOfItem(atPath: u.path)[.size]) as? NSNumber)?.int64Value ?? -1
    }
    static func sha256(_ u: URL) throws -> String {
        let h = try FileHandle(forReadingFrom: u)
        defer { try? h.close() }
        var ctx = SHA256()
        while true {
            let d = try h.read(upToCount: 1_048_576) ?? Data()
            if d.isEmpty { break }
            ctx.update(data: d)
        }
        return ctx.finalize().map { String(format: "%02x", $0) }.joined()
    }
    func final(_ f: String) -> URL { atts.appendingPathComponent(f) }
    func part(_ f: String) -> URL { parts.appendingPathComponent(f + ".part") }

    func space() -> (free: Int64, total: Int64) {
        let v = try? root.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey, .volumeTotalCapacityKey])
        return (v?.volumeAvailableCapacityForImportantUsage ?? 0, Int64(v?.volumeTotalCapacity ?? 0))
    }
    func reserve() -> Int64 {
        if let r = cfg.reserveBytes { return r }
        return max(1_073_741_824, space().total / 20)
    }

    func save() {
        if saveScheduled { return }
        saveScheduled = true
        q.asyncAfter(deadline: .now() + 1) { self.saveNow() }
    }
    func saveNow() {
        saveScheduled = false
        if let d = try? JSONEncoder().encode(items) { try? d.write(to: queueFile, options: .atomic) }
        if let d = try? JSONEncoder().encode(cfg) { try? d.write(to: cfgFile, options: .atomic) }
    }

    func send(_ ev: String, _ data: [String: Any]) { emit?(ev, data) }

    func status(detail: Bool) -> [String: Any] {
        var c: [String: Int] = [:]
        var bytesDone: Int64 = 0, bytesTotal: Int64 = 0, fetched: Int64 = 0
        for it in items.values {
            c[it.state, default: 0] += 1
            fetched += it.fetched
            if it.state == "missing" { continue }
            bytesTotal += it.size
            bytesDone += it.state == "done" ? it.size : it.bytes + (inflight[it.file] ?? 0)
        }
        let sp = space()
        var o: [String: Any] = [
            "queued": c["queued", default: 0], "active": tasks.count, "done": c["done", default: 0],
            "failed": c["failed", default: 0], "missing": c["missing", default: 0], "auth": c["auth", default: 0],
            "total": items.count, "bytesDone": bytesDone, "bytesTotal": bytesTotal, "fetched": fetched,
            "pausedReason": (cfg.paused ? "paused" : pausedReason) ?? NSNull(),
            "free": sp.free, "reserve": reserve(), "ready": ready, "atts": atts.path
        ]
        if detail {
            o["items"] = items.values.map { it -> [String: Any] in
                ["file": it.file, "state": it.state, "size": it.size, "bytes": it.bytes, "fetched": it.fetched,
                 "sha256": (it.gotSha ?? it.sha256).map { $0 as Any } ?? NSNull(), "verified": it.sha256 != nil && it.gotSha == it.sha256,
                 "attempts": it.attempts, "lastError": it.lastError ?? NSNull()]
            }
        }
        return o
    }

    // MARK: queue

    func reconcile(_ all: [URLSessionTask]) {
        var live = Set<String>()
        for t in all {
            guard let (f, _) = parseDesc(t.taskDescription), var it = items[f], let dt = t as? URLSessionDownloadTask,
                  t.state == .running || t.state == .suspended, tasks[f] == nil else { t.cancel(); continue }
            tasks[f] = dt; live.insert(f)
            it.state = "active"; items[f] = it
            if t.state == .suspended { t.resume() }
        }
        // the .part file on disk, not the (debounced) queue json, is the resume offset:
        // a kill between an append and the next save must not replay a segment
        for (f, var it) in items where it.state != "done" && !live.contains(f) {
            if it.state == "active" { it.state = "queued" }
            it.bytes = max(0, NoetTransferEngine.size(part(f)))
            if it.bytes > it.size { try? FileManager.default.removeItem(at: part(f)); it.bytes = 0 }
            items[f] = it
        }
        for (f, var it) in items where it.state == "done" && NoetTransferEngine.size(final(f)) != it.size {
            it.state = "queued"; it.bytes = 0; it.gotSha = nil; items[f] = it     // deleted behind our back
        }
        ready = true
        NSLog("NoetTransfer ready: %d items, %d live tasks", items.count, live.count)
        pump()
    }

    func enqueue(_ list: [[String: Any]]) -> [String: Any] {
        var added = 0, already = 0
        for o in list {
            guard let f = o["file"] as? String, let path = o["path"] as? String, !f.contains("/") else { continue }
            let size = (o["size"] as? NSNumber)?.int64Value ?? 0
            let sha = (o["sha256"] as? String).flatMap { $0.isEmpty ? nil : $0.lowercased() }
            let pr = (o["priority"] as? NSNumber)?.intValue ?? 2
            if var ex = items[f] {
                ex.path = path; ex.priority = pr
                let changed = size != ex.size || (sha != nil && ex.gotSha != nil && sha != ex.gotSha)
                switch ex.state {
                case "done":
                    if changed {          // the server holds a different blob now: fetch it again
                        try? FileManager.default.removeItem(at: final(f))
                        ex = TItem(file: f, path: path, size: size, sha256: sha, priority: pr, state: "queued")
                        added += 1
                    } else { if ex.sha256 == nil { ex.sha256 = sha }; already += 1 }
                case "failed":
                    if size != ex.size || sha != ex.sha256 { ex.state = "queued"; ex.attempts = 0; ex.size = size; ex.sha256 = sha; added += 1 }
                case "missing", "auth":
                    ex.state = "queued"; ex.size = size; ex.sha256 = sha; ex.errs = 0; ex.nextAt = 0; added += 1
                default:
                    if size != ex.size { try? FileManager.default.removeItem(at: part(f)); ex.bytes = 0 }
                    ex.size = size; ex.sha256 = sha
                }
                items[f] = ex
                continue
            }
            var it = TItem(file: f, path: path, size: size, sha256: sha, priority: pr, state: "queued")
            // a file already on disk (e.g. the queue file was lost) is adopted after a hash check
            if NoetTransferEngine.size(final(f)) == size, let got = try? NoetTransferEngine.sha256(final(f)),
               sha == nil || sha == got {
                it.state = "done"; it.gotSha = got; it.bytes = size; it.doneAt = Date().timeIntervalSince1970
                already += 1
            } else {
                it.bytes = max(0, NoetTransferEngine.size(part(f)))
                if it.bytes > size { try? FileManager.default.removeItem(at: part(f)); it.bytes = 0 }
                added += 1
            }
            items[f] = it
        }
        save()
        pump()
        return ["added": added, "already": already, "total": items.count]
    }

    func remove(_ files: [String]) -> Int {
        var n = 0
        for f in files where !f.contains("/") {
            if let t = tasks[f] { t.cancel(); tasks[f] = nil }
            try? FileManager.default.removeItem(at: final(f))
            try? FileManager.default.removeItem(at: part(f))
            if items.removeValue(forKey: f) != nil { n += 1 }
        }
        save(); pump()
        return n
    }

    func schedulePump(after s: Double) {
        let at = Date().timeIntervalSince1970 + s
        if pumpScheduledAt > Date().timeIntervalSince1970 && pumpScheduledAt <= at { return }
        pumpScheduledAt = at
        q.asyncAfter(deadline: .now() + s) { self.pumpScheduledAt = 0; self.pump() }
    }

    func pump() {
        guard ready, !cfg.paused, !cfg.base.isEmpty else { return }
        let now = Date().timeIntervalSince1970
        if tasks.count >= cfg.maxActive { return }
        let queued = items.values.filter { $0.state == "queued" }
        let cands = queued.filter { $0.nextAt <= now }.sorted {
            ($0.priority, $0.size, $0.file) < ($1.priority, $1.size, $1.file)
        }
        let free = space().free, res = reserve()
        var owed: Int64 = 0
        for (f, _) in tasks { if let it = items[f] { owed += max(0, it.size - it.bytes - (inflight[f] ?? 0)) } }
        var blocked = false
        var active = tasks.count
        for it in cands {
            if active >= cfg.maxActive { break }
            let need = max(0, it.size - it.bytes)
            // the reserve guard: never let the mirror eat into the last max(1 GB, 5 %)
            if free - owed - need < res { blocked = true; break }
            submit(it)
            owed += need; active += 1
        }
        let reason: String? = blocked ? "disk" : nil
        if reason != pausedReason {
            pausedReason = reason
            NSLog("NoetTransfer paused=%@ free=%lld reserve=%lld", reason ?? "no", free, res)
            send("paused", status(detail: false))
        }
        if blocked { schedulePump(after: 10) }
        if let next = queued.filter({ $0.nextAt > now }).map({ $0.nextAt }).min() { schedulePump(after: max(0.5, next - now)) }
        save()
    }

    func submit(_ it0: TItem) {
        var it = it0
        var s = cfg.base + it.path
        if headers["Authorization"] == nil, let t = cfg.ticket {
            s += (s.contains("?") ? "&" : "?") + "ticket=" + (t.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? t)
        }
        guard let url = URL(string: s) else { it.state = "failed"; it.lastError = "bad url"; items[it.file] = it; return }
        var req = URLRequest(url: url)
        req.allowsCellularAccess = cfg.cellular
        req.allowsExpensiveNetworkAccess = cfg.cellular
        for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
        let start = it.bytes
        let ranged = it.size > cfg.segment || start > 0
        if ranged {
            let end = min(start + cfg.segment, it.size) - 1
            req.setValue("bytes=\(start)-\(end)", forHTTPHeaderField: "Range")
            if let e = it.etag { req.setValue(e, forHTTPHeaderField: "If-Range") }
        }
        let t = session.downloadTask(with: req)
        t.taskDescription = it.file + "|" + String(start)
        t.countOfBytesClientExpectsToReceive = ranged ? min(cfg.segment, it.size - start) : it.size
        tasks[it.file] = t
        inflight[it.file] = 0
        it.state = "active"
        items[it.file] = it
        t.resume()
    }

    func parseDesc(_ d: String?) -> (String, Int64)? {
        guard let d = d, let i = d.lastIndex(of: "|") else { return nil }
        return (String(d[..<i]), Int64(d[d.index(after: i)...]) ?? 0)
    }

    func transient(_ it: inout TItem, _ msg: String) {
        it.errs += 1
        let backoff = min(300.0, 2.0 * pow(2.0, Double(min(it.errs - 1, 8)))) * Double.random(in: 0.8...1.2)
        it.nextAt = Date().timeIntervalSince1970 + backoff
        it.state = "queued"
        it.lastError = msg
    }

    // MARK: URLSession delegate (runs on q)

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard let (f, _) = parseDesc(downloadTask.taskDescription) else { return }
        inflight[f] = totalBytesWritten
        let now = Date().timeIntervalSince1970
        if now - lastProgress > 0.5 { lastProgress = now; send("progress", status(detail: false)) }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard let (f, start) = parseDesc(downloadTask.taskDescription), var it = items[f] else { return }
        let fm = FileManager.default
        let http = downloadTask.response as? HTTPURLResponse
        let code = http?.statusCode ?? 0
        let got = NoetTransferEngine.size(location)
        it.fetched += max(0, got)
        let etag = http?.value(forHTTPHeaderField: "ETag")
        defer { items[f] = it; save() }
        switch code {
        case 200:
            // whole body: the first request of a small file, or If-Range saw a changed blob
            try? fm.removeItem(at: part(f))
            do { try fm.moveItem(at: location, to: part(f)) } catch { transient(&it, "move: \(error.localizedDescription)"); return }
            it.bytes = got; it.etag = etag; it.errs = 0
            if got != it.size { it.size = got }     // the blob changed server-side; the hash check decides
        case 206:
            let cr = http?.value(forHTTPHeaderField: "Content-Range") ?? ""
            let m = cr.split(whereSeparator: { " -/".contains($0) })
            let a = m.count >= 2 ? Int64(m[1]) ?? -1 : -1
            // RESUME OFFSET: the segment must start exactly where the part file ends
            let cur = max(0, NoetTransferEngine.size(part(f)))
            let b = m.count >= 3 ? Int64(m[2]) ?? -1 : -1
            // a body longer than its Content-Range is never appended; a SHORTER one (a
            // connection dropped mid-segment and reported as finished) is a valid prefix —
            // the next request continues from the part's real size, the sha check is final
            guard a == cur, a == start, b >= a, got <= b - a + 1 else {
                it.bytes = cur; transient(&it, "range misaligned: got \(cr) want \(cur)"); return
            }
            do {
                if !fm.fileExists(atPath: part(f).path) { fm.createFile(atPath: part(f).path, contents: nil) }
                let w = try FileHandle(forWritingTo: part(f))
                try w.seekToEnd()
                let r = try FileHandle(forReadingFrom: location)
                while true {
                    let d = try r.read(upToCount: 1_048_576) ?? Data()
                    if d.isEmpty { break }
                    try w.write(contentsOf: d)
                }
                try r.close(); try w.close()
            } catch { transient(&it, "append: \(error.localizedDescription)"); return }
            it.bytes = NoetTransferEngine.size(part(f)); it.etag = etag ?? it.etag; it.errs = 0
        case 401, 403:
            it.state = "auth"; it.lastError = "HTTP \(code)"
            send("authExpired", ["file": f, "status": code])
            return
        case 404:
            it.state = "missing"; it.lastError = "HTTP 404"
            send("missing", ["file": f])
            return
        case 416:
            try? fm.removeItem(at: part(f)); it.bytes = 0
            transient(&it, "HTTP 416"); return
        default:
            transient(&it, "HTTP \(code)"); return
        }
        if it.bytes < it.size { it.state = "queued"; return }
        finalize(&it)
    }

    func finalize(_ it: inout TItem) {
        let f = it.file, fm = FileManager.default
        var failMsg: String?
        var sha = ""
        if it.bytes != it.size { failMsg = "size \(it.bytes) != \(it.size)" }
        else {
            do { sha = try NoetTransferEngine.sha256(part(f)) } catch { failMsg = "hash: \(error.localizedDescription)" }
            if failMsg == nil, let want = it.sha256, want != sha { failMsg = "sha256 mismatch" }
        }
        if let msg = failMsg {
            try? fm.removeItem(at: part(f))
            it.bytes = 0; it.attempts += 1; it.lastError = msg
            it.state = it.attempts >= 3 ? "failed" : "queued"
            NSLog("NoetTransfer integrity fail %@: %@ (attempt %d)", f, msg, it.attempts)
            send("failed", ["file": f, "error": msg, "attempts": it.attempts, "final": it.state == "failed"])
            return
        }
        do {
            try? fm.removeItem(at: final(f))
            try fm.moveItem(at: part(f), to: final(f))
        } catch { transient(&it, "finalize: \(error.localizedDescription)"); return }
        var u = final(f); NoetTransferEngine.exclude(&u, true)
        it.gotSha = sha; it.state = "done"; it.doneAt = Date().timeIntervalSince1970; it.lastError = nil
        send("completed", ["file": f, "sha256": sha, "size": it.size, "verified": it.sha256 != nil, "fetched": it.fetched])
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let (f, _) = parseDesc(task.taskDescription) else { return }
        if tasks[f] === task { tasks[f] = nil; inflight[f] = nil }
        if var it = items[f], it.state == "active" {
            if let e = error as NSError? {
                if e.code == NSURLErrorCancelled && cfg.paused { it.state = "queued" }   // pause(): no backoff
                else { transient(&it, e.localizedDescription) }
            } else { it.state = "queued" }
            items[f] = it
        }
        save()
        pump()
        if tasks.isEmpty { send("progress", status(detail: false)) }
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        saveNow()
        DispatchQueue.main.async { let c = self.bgCompletion; self.bgCompletion = nil; c?() }
    }

    // MARK: uploads (plan §10: sequential chunked PUT, resumable via GET /att/status)

    lazy var upSession: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 60
        return URLSession(configuration: c)
    }()

    func upload(file f: String, path: String, statusPath: String, chunk: Int64, headers h: [String: String]) async throws -> [String: Any] {
        if cfg.pullOnly { throw NSError(domain: "noet", code: 1, userInfo: [NSLocalizedDescriptionKey: "pull-only build: uploads refused"]) }
        let src = final(f)
        let total = NoetTransferEngine.size(src)
        if total <= 0 { throw NSError(domain: "noet", code: 2, userInfo: [NSLocalizedDescriptionKey: "no local file"]) }
        let sha = try NoetTransferEngine.sha256(src)
        func call(_ method: String, _ p: String, _ body: Data?) async throws -> (Int, [String: Any]) {
            guard let url = URL(string: cfg.base + p) else { throw NSError(domain: "noet", code: 3) }
            var r = URLRequest(url: url); r.httpMethod = method
            for (k, v) in h { r.setValue(v, forHTTPHeaderField: k) }
            r.allowsCellularAccess = cfg.cellular; r.allowsExpensiveNetworkAccess = cfg.cellular
            let (d, resp) = body != nil ? try await upSession.upload(for: r, from: body!) : try await upSession.data(for: r)
            let j = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] ?? [:]
            return ((resp as? HTTPURLResponse)?.statusCode ?? 0, j)
        }
        let (sc, st) = try await call("GET", statusPath, nil)
        if sc == 401 || sc == 403 { throw NSError(domain: "noet", code: sc, userInfo: [NSLocalizedDescriptionKey: "HTTP \(sc)"]) }
        if (st["exists"] as? Bool) == true, (st["size"] as? NSNumber)?.int64Value == total {
            var u = src; NoetTransferEngine.exclude(&u, true)
            return ["ok": true, "sha256": sha, "already": true, "size": total]
        }
        var offset = (st["partial"] as? NSNumber)?.int64Value ?? 0
        let resumedFrom = offset
        if offset > total { offset = 0 }
        let rh = try FileHandle(forReadingFrom: src)
        defer { try? rh.close() }
        var puts = 0
        while true {
            try rh.seek(toOffset: UInt64(offset))
            let data = offset < total ? (try rh.read(upToCount: Int(min(chunk, total - offset))) ?? Data()) : Data()
            let (code, j) = try await call("PUT", path + "&offset=\(offset)&total=\(total)&sha256=\(sha)", data)
            puts += 1
            if code == 200, j["sha256"] != nil { break }
            if code == 200, let o = (j["offset"] as? NSNumber)?.int64Value { offset = o }
            else if code == 409, let o = (j["offset"] as? NSNumber)?.int64Value { offset = o }
            else { throw NSError(domain: "noet", code: code, userInfo: [NSLocalizedDescriptionKey: (j["error"] as? String) ?? "HTTP \(code)"]) }
            send("uploadProgress", ["file": f, "offset": offset, "total": total])
            if puts > 4 + Int(total / max(1, chunk)) * 3 { throw NSError(domain: "noet", code: 5, userInfo: [NSLocalizedDescriptionKey: "upload not converging"]) }
        }
        // on the server now: the phone copy no longer needs to ride in the iCloud backup
        var u = src; NoetTransferEngine.exclude(&u, true)
        return ["ok": true, "sha256": sha, "size": total, "resumedFrom": resumedFrom, "puts": puts]
    }
}

/// JS: `Capacitor.Plugins.NoetTransfer` (registered in NoetBridgeViewController).
@objc(NoetTransferPlugin)
public class NoetTransferPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NoetTransferPlugin"
    public let jsName = "NoetTransfer"
    public let pluginMethods: [CAPPluginMethod] = [
        "configure", "enqueue", "status", "pause", "resume", "remove", "upload", "writeChunk",
        "freeSpace", "setExcluded", "sha256", "keepAwake", "viewCopy"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    let E = NoetTransferEngine.shared

    override public func load() {
        E.emit = { [weak self] ev, data in DispatchQueue.main.async { self?.notifyListeners(ev, data: data) } }
    }

    @objc func configure(_ call: CAPPluginCall) {
        let o = call.options ?? [:]
        E.q.async {
            if let b = o["base"] as? String { self.E.cfg.base = b }
            if o.keys.contains("ticket") { self.E.cfg.ticket = o["ticket"] as? String }
            if let h = o["headers"] as? [String: String] { self.E.headers = h }
            if let c = o["cellular"] as? Bool { self.E.cfg.cellular = c }
            if o.keys.contains("reserveBytes") { self.E.cfg.reserveBytes = (o["reserveBytes"] as? NSNumber)?.int64Value }
            if let p = o["pullOnly"] as? Bool { self.E.cfg.pullOnly = p }
            if let m = o["maxActive"] as? NSNumber { self.E.cfg.maxActive = max(1, m.intValue) }
            if let s = o["segment"] as? NSNumber { self.E.cfg.segment = max(65_536, s.int64Value) }
            // a fresh ticket/token: items parked on auth failure go again
            if o["ticket"] != nil || o["headers"] != nil {
                for (f, var it) in self.E.items where it.state == "auth" { it.state = "queued"; it.nextAt = 0; self.E.items[f] = it }
            }
            self.E.saveNow()
            self.E.pump()
            call.resolve(self.E.status(detail: false))
        }
    }
    @objc func enqueue(_ call: CAPPluginCall) {
        let list = (call.options?["items"] as? [[String: Any]]) ?? []
        E.q.async { call.resolve(self.E.enqueue(list)) }
    }
    @objc func status(_ call: CAPPluginCall) {
        let d = call.getBool("detail") ?? false
        E.q.async { call.resolve(self.E.status(detail: d)) }
    }
    @objc func pause(_ call: CAPPluginCall) {
        E.q.async {
            self.E.cfg.paused = true
            for (_, t) in self.E.tasks { t.cancel() }
            self.E.saveNow(); call.resolve(self.E.status(detail: false))
        }
    }
    @objc func resume(_ call: CAPPluginCall) {
        E.q.async { self.E.cfg.paused = false; self.E.pump(); call.resolve(self.E.status(detail: false)) }
    }
    @objc func remove(_ call: CAPPluginCall) {
        let files = (call.options?["files"] as? [String]) ?? []
        E.q.async { call.resolve(["removed": self.E.remove(files)]) }
    }
    @objc func upload(_ call: CAPPluginCall) {
        guard let f = call.getString("file"), let p = call.getString("path"), let sp = call.getString("statusPath") else {
            call.reject("file, path, statusPath required"); return
        }
        let chunk = Int64(call.getInt("chunk") ?? 8 * 1_048_576)
        let h = (call.options?["headers"] as? [String: String]) ?? [:]
        Task {
            do { call.resolve(try await self.E.upload(file: f, path: p, statusPath: sp, chunk: chunk, headers: h)) }
            catch { call.reject(error.localizedDescription, String((error as NSError).code)) }
        }
    }
    /// local attachment bytes (camera/photos/files picker) -> atts/<file>, base64 chunks
    @objc func writeChunk(_ call: CAPPluginCall) {
        guard let f = call.getString("file"), !f.contains("/"), let b64 = call.getString("data"),
              let d = Data(base64Encoded: b64) else { call.reject("file and base64 data required"); return }
        let append = call.getBool("append") ?? false
        E.q.async {
            let u = self.E.final(f)
            do {
                if !append || !FileManager.default.fileExists(atPath: u.path) {
                    try d.write(to: u, options: .atomic)
                } else {
                    let w = try FileHandle(forWritingTo: u); try w.seekToEnd(); try w.write(contentsOf: d); try w.close()
                }
                var x = u; NoetTransferEngine.exclude(&x, false)   // phone-only original: stays in the backup
                call.resolve(["size": NoetTransferEngine.size(u), "path": u.path])
            } catch { call.reject(error.localizedDescription) }
        }
    }
    @objc func freeSpace(_ call: CAPPluginCall) {
        E.q.async { let s = self.E.space(); call.resolve(["free": s.free, "total": s.total, "reserve": self.E.reserve()]) }
    }
    @objc func setExcluded(_ call: CAPPluginCall) {
        guard let f = call.getString("file"), !f.contains("/") else { call.reject("file required"); return }
        var u = E.final(f); NoetTransferEngine.exclude(&u, call.getBool("excluded") ?? true)
        let v = try? u.resourceValues(forKeys: [.isExcludedFromBackupKey])
        call.resolve(["excluded": v?.isExcludedFromBackup ?? false])
    }
    @objc func sha256(_ call: CAPPluginCall) {
        guard let f = call.getString("file"), !f.contains("/") else { call.reject("file required"); return }
        E.q.async {
            do { call.resolve(["sha256": try NoetTransferEngine.sha256(self.E.final(f)), "size": NoetTransferEngine.size(self.E.final(f))]) }
            catch { call.reject(error.localizedDescription) }
        }
    }
    /// QuickLook and the share sheet title a file by its NAME, so handing them the mirrored blob
    /// (`<id>__<safe>`) shows the id prefix. This returns a hard link (a copy if linking fails)
    /// carrying the attachment's display name, in its own Caches/noet-ql/<uuid>/ dir. The blob
    /// is never renamed: its name is the mirror index key. A name with no extension gets one
    /// from the MIME type when that maps to one, so QuickLook can pick a viewer; otherwise it
    /// stays bare. Earlier links are cleared on every call (only one preview/share is live).
    @objc func viewCopy(_ call: CAPPluginCall) {
        let fm = FileManager.default
        guard let src = call.getString("path"), fm.fileExists(atPath: src) else {
            call.reject("path of an existing file required"); return
        }
        var name = (call.getString("name") ?? "").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: ":", with: "_").trimmingCharacters(in: .whitespacesAndNewlines)
        while name.hasPrefix(".") { name.removeFirst() }
        if name.isEmpty { name = "file" }
        if (name as NSString).pathExtension.isEmpty, let mime = call.getString("type"),
           mime != "application/octet-stream", let ext = UTType(mimeType: mime)?.preferredFilenameExtension {
            name += "." + ext
        }
        E.q.async {
            let base = fm.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("noet-ql", isDirectory: true)
            try? fm.removeItem(at: base)
            let dir = base.appendingPathComponent(UUID().uuidString, isDirectory: true)
            let dst = dir.appendingPathComponent(name)
            do {
                try fm.createDirectory(at: dir, withIntermediateDirectories: true)
                do { try fm.linkItem(at: URL(fileURLWithPath: src), to: dst) }
                catch { try fm.copyItem(at: URL(fileURLWithPath: src), to: dst) }
                call.resolve(["path": dst.path, "name": name])
            } catch { call.reject(error.localizedDescription) }
        }
    }
    @objc func keepAwake(_ call: CAPPluginCall) {
        let on = call.getBool("on") ?? false
        DispatchQueue.main.async { UIApplication.shared.isIdleTimerDisabled = on; call.resolve(["on": on]) }
    }
}
