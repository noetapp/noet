import Foundation
import Capacitor

/// Transcripts on the phone (Apple's engine; the shared NoetSpeech in desktop/src-tauri/swift).
/// JS: `Capacitor.Plugins.NoetSpeech`. It reads a file this app already keeps; nothing is sent.
@objc(NoetSpeechPlugin)
public class NoetSpeechPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NoetSpeechPlugin"
    public let jsName = "NoetSpeech"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "transcribe", returnType: CAPPluginReturnPromise)
    ]

    @objc func status(_ call: CAPPluginCall) {
        call.resolve(["available": NoetSpeech.available])
    }

    @objc func transcribe(_ call: CAPPluginCall) {
        guard let path = call.getString("path"), !path.isEmpty else { call.reject("path is required", "bad_args"); return }
        let url = path.hasPrefix("file:") ? URL(string: path) : URL(fileURLWithPath: path)
        // only the app's own files: the page holds note HTML from anywhere
        let home = URL(fileURLWithPath: NSHomeDirectory()).standardizedFileURL.resolvingSymlinksInPath().path + "/"
        guard let url, url.standardizedFileURL.resolvingSymlinksInPath().path.hasPrefix(home) else {
            call.reject("not a file of this app", "bad_args"); return
        }
        Task {
            let result = await NoetSpeech.transcribe(url)
            call.resolve(["kind": result.kind, "text": result.text, "note": result.note])
        }
    }
}
