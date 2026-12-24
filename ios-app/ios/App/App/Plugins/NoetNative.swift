import Foundation
import Capacitor
import AuthenticationServices
import Security
import UniformTypeIdentifiers

/// App-local plugin (plan §9): system OAuth sheet + Keychain token storage.
/// JS: `Capacitor.Plugins.NoetNative` (registered in NoetBridgeViewController).
@objc(NoetNativePlugin)
public class NoetNativePlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    public let identifier = "NoetNativePlugin"
    public let jsName = "NoetNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "oauth", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secureGet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secureSet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secureRemove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pasteboardWrite", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "sendPaste", returnType: CAPPluginReturnPromise)
    ]

    static let keychainService = "online.noet.app"
    private var authSession: ASWebAuthenticationSession?   // retained while the sheet is up

    // MARK: OAuth

    @objc func oauth(_ call: CAPPluginCall) {
        guard let s = call.getString("url"), let url = URL(string: s),
              let scheme = call.getString("callbackScheme"), !scheme.isEmpty else {
            call.reject("url and callbackScheme are required", "bad_args"); return
        }
        NSLog("NoetNative.oauth open %@", url.absoluteString)   // PKCE challenge only — no secret
        DispatchQueue.main.async {
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { [weak self] cb, err in
                self?.authSession = nil
                if let cb = cb { call.resolve(["url": cb.absoluteString]); return }
                if let e = err as? ASWebAuthenticationSessionError, e.code == .canceledLogin {
                    call.reject("sign-in canceled", "canceled"); return
                }
                call.reject(err?.localizedDescription ?? "oauth failed", "oauth_failed")
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = false   // reuse the GitHub cookie
            self.authSession = session
            if !session.start() {
                self.authSession = nil
                call.reject("could not start the sign-in sheet", "start_failed")
            }
        }
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        if let w = bridge?.viewController?.view.window { return w }
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return scenes.flatMap { $0.windows }.first { $0.isKeyWindow } ?? ASPresentationAnchor()
    }

    // MARK: Keychain (kSecAttrAccessibleAfterFirstUnlock so background wakes can read it)

    private func baseQuery(_ key: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: NoetNativePlugin.keychainService,
         kSecAttrAccount as String: key]
    }

    @objc func secureGet(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { call.reject("key required"); return }
        var q = baseQuery(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        let st = SecItemCopyMatching(q as CFDictionary, &out)
        if st == errSecItemNotFound { call.resolve(["value": NSNull()]); return }
        guard st == errSecSuccess, let d = out as? Data, let v = String(data: d, encoding: .utf8) else {
            call.reject("keychain read failed (\(st))", "keychain"); return
        }
        call.resolve(["value": v])
    }

    @objc func secureSet(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), let value = call.getString("value") else {
            call.reject("key and value required"); return
        }
        let data = Data(value.utf8)
        let attrs: [String: Any] = [kSecValueData as String: data,
                                    kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock]
        var st = SecItemUpdate(baseQuery(key) as CFDictionary, attrs as CFDictionary)
        if st == errSecItemNotFound {
            var add = baseQuery(key)
            add.merge(attrs) { $1 }
            st = SecItemAdd(add as CFDictionary, nil)
        }
        if st == errSecSuccess { call.resolve() } else { call.reject("keychain write failed (\(st))", "keychain") }
    }

    @objc func secureRemove(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { call.reject("key required"); return }
        let st = SecItemDelete(baseQuery(key) as CFDictionary)
        if st == errSecSuccess || st == errSecItemNotFound { call.resolve() }
        else { call.reject("keychain delete failed (\(st))", "keychain") }
    }

    // MARK: Pasteboard (AGENTS.md "iOS paste")
    //
    // WKWebView's paste only hands the page what WebKit maps to web types. A PDF from the
    // Files app, or an iPhone photo (HEIC), arrives as a paste event with EMPTY
    // clipboardData, and WebKit's edit menu does not even offer Paste for them. So when the
    // pasteboard holds file-like items, NoetContentViewPatch (NoetBridgeViewController)
    // enables Paste, and its paste: override calls takePaste() INSIDE the system paste
    // action (the read happens during the user's own Paste, so no "Allow Paste" prompt).
    // takePaste writes each item to a temp file and emits a "paste" event; the web layer
    // (noet-extras hookNativePaste) turns them into Files → Attach.addOrInline. WebKit
    // never sees that paste, so there is exactly one insert.

    static weak var shared: NoetNativePlugin?
    override public func load() { NoetNativePlugin.shared = self }

    /// Types that are words, not a file: the web paste handles items that carry them.
    private static func isText(_ t: UTType) -> Bool {
        t.conforms(to: .text) || t.conforms(to: .html) || t.conforms(to: .rtf) || t.conforms(to: .plainText)
    }
    /// A representation that IS a file: image, PDF, audio/video, archive, office docs, or any
    /// other public data type that is not a URL/text and not an Apple-private flavour.
    private static func isFileType(_ t: UTType) -> Bool {
        if t.conforms(to: .image) || t.conforms(to: .pdf) || t.conforms(to: .audiovisualContent) || t.conforms(to: .archive) { return true }
        if isText(t) || t.conforms(to: .url) { return false }
        let id = t.identifier
        if id.hasPrefix("dyn.") || id.hasPrefix("com.apple.") || id.hasPrefix("iOS rich content") { return false }
        return t.conforms(to: .data) || t.conforms(to: .content)
    }
    /// Per item: its richest file representation, or nil when the item is text-like.
    /// Images win even beside text (a Safari image copy carries HTML + URL too), which is
    /// also what WebKit does (it hands the page image files next to text/html). A PDF or any
    /// other file type only counts when the item has no text at all: Office/iWork/Excel
    /// copies carry a PDF rendering beside their HTML/TSV, and those must still paste as
    /// text/tables (QA 2026-09-23: html table + com.adobe.pdf pasted a PDF chip, and a
    /// text+PDF paste into the search field was swallowed).
    private static func fileType(ofItem types: [String]) -> UTType? {
        let uts = types.compactMap { UTType($0) }
        if let strong = uts.first(where: { $0.conforms(to: .image) }) { return strong }
        if uts.contains(where: { isText($0) }) { return nil }
        return uts.first(where: { isFileType($0) })
    }
    /// Detection only — reads type names, never contents (no paste prompt).
    static func hasFileItems() -> Bool {
        (UIPasteboard.general.types(forItemSet: nil) ?? []).contains { fileType(ofItem: $0) != nil }
    }

    /// Called from WKContentView's paste: (main thread). true = handled here, WebKit skips it.
    static func takePaste() -> Bool {
        guard let plugin = shared, hasFileItems() else { return false }
        let pb = UIPasteboard.general
        let providers = pb.itemProviders
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("noet-paste", isDirectory: true)
        try? FileManager.default.removeItem(at: dir)   // the previous paste's files were read already
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var out: [[String: Any]] = []
        let stamp = Int(Date().timeIntervalSince1970)
        for (i, types) in (pb.types(forItemSet: nil) ?? []).enumerated() {
            guard let ut = fileType(ofItem: types),
                  let data = pb.data(forPasteboardType: ut.identifier, inItemSet: IndexSet(integer: i))?.first else { continue }
            var name = (i < providers.count ? providers[i].suggestedName : nil) ?? ""
            if name.isEmpty { name = (ut.conforms(to: .image) ? "Pasted image " : "Pasted file ") + String(stamp) + (i > 0 ? "-\(i)" : "") }
            if (name as NSString).pathExtension.isEmpty { name += "." + (ut.preferredFilenameExtension ?? "bin") }
            let safe = name.replacingOccurrences(of: "/", with: "_")
            let f = dir.appendingPathComponent("\(i)-" + safe)
            do { try data.write(to: f) } catch { NSLog("NoetNative.takePaste write failed: %@", error.localizedDescription); continue }
            out.append(["name": name, "type": ut.preferredMIMEType ?? "application/octet-stream", "path": f.absoluteString, "size": data.count])
        }
        if out.isEmpty { return false }
        NSLog("NoetNative.takePaste -> %d item(s)", out.count)
        plugin.notifyListeners("paste", data: ["items": out])
        return true
    }


    /// Test support: put items on the general pasteboard ({items: [{uti, data (b64), name?}]}).
    /// Writing the app's own pasteboard is harmless, so this ships in every build.
    @objc func pasteboardWrite(_ call: CAPPluginCall) {
        guard let items = call.getArray("items", JSObject.self) else { call.reject("items required"); return }
        var provs: [NSItemProvider] = []
        for it in items {
            // one item may carry several representations (reps: [{uti, data}]), like a
            // Safari/Photos copy that offers HTML + an image + a URL for the same thing
            let reps = (it["reps"] as? [JSObject]) ?? [it]
            let p = NSItemProvider()
            for r in reps {
                guard let uti = r["uti"] as? String, let b64 = r["data"] as? String, let d = Data(base64Encoded: b64) else { continue }
                p.registerDataRepresentation(forTypeIdentifier: uti, visibility: .all) { cb in cb(d, nil); return nil }
            }
            if let n = it["name"] as? String { p.suggestedName = n }
            provs.append(p)
        }
        DispatchQueue.main.async {
            UIPasteboard.general.setItemProviders(provs, localOnly: true, expirationDate: nil)
            call.resolve(["types": UIPasteboard.general.types])
        }
    }

    /// Test support: the edit menu's Paste — sends paste: up the responder chain from the
    /// first responder (WKContentView while the editor has focus): WebKit's real paste path.
    @objc func sendPaste(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let paste = #selector(UIResponderStandardEditActions.paste(_:))
            // what the edit menu would show: does the web content view offer Paste now?
            let content = self.bridge?.webView?.scrollView.subviews.first { NSStringFromClass(type(of: $0)).hasPrefix("WKContent") }
            let canPaste = content?.canPerformAction(paste, withSender: nil) ?? false
            let ok = UIApplication.shared.sendAction(paste, to: nil, from: nil, for: nil)
            call.resolve(["sent": ok, "canPaste": canPaste, "contentClass": content.map { NSStringFromClass(type(of: $0)) } ?? ""])
        }
    }
}
