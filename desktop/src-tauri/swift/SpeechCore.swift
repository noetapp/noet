// Words from a recording, on this device, with Apple's speech engine (macOS and iOS 26).
// Nothing here sends audio anywhere; the system may fetch Apple's language model once.
// Built twice: into the desktop app's `noet-speech` helper (desktop/src-tauri/build.rs) and into the
// iPhone app (ios-app, NoetSpeech.swift). The recording is only read.
import AVFoundation
import Foundation
import Speech

/// kind: "text" (with `text`), "silent", "unsupported" (no engine here), "unreadable", "failed" (with `note`).
struct NoetSpeechResult: Encodable {
    let kind: String
    var text: String = ""
    var note: String = ""
}

enum NoetSpeech {
    static var available: Bool {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) { return SpeechTranscriber.isAvailable }
        #endif
        return false
    }

    static func transcribe(_ url: URL) async -> NoetSpeechResult {
        guard available else { return NoetSpeechResult(kind: "unsupported") }
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) {
            let asset = AVURLAsset(url: url)
            guard let (playable, protected) = try? await asset.load(.isPlayable, .hasProtectedContent),
                  playable, !protected else { return NoetSpeechResult(kind: "unreadable") }
            guard let sound = try? await asset.loadTracks(withMediaType: .audio) else { return NoetSpeechResult(kind: "unreadable") }
            if sound.isEmpty { return NoetSpeechResult(kind: "silent") }
            // The analyzer reads sound files. A video's sound is first copied out to a temporary file.
            let pictures = (try? await asset.loadTracks(withMediaType: .video))?.isEmpty == false
            var source = url
            var temporary: URL?
            defer { if let temporary { try? FileManager.default.removeItem(at: temporary) } }
            if pictures || (try? AVAudioFile(forReading: url)) == nil {
                let out = FileManager.default.temporaryDirectory.appendingPathComponent("noet-sound-\(UUID().uuidString).m4a")
                temporary = out
                guard let export = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetAppleM4A) else {
                    return NoetSpeechResult(kind: "unreadable")
                }
                do { try await export.export(to: out, as: .m4a) } catch { return NoetSpeechResult(kind: "unreadable") }
                source = out
            }
            do { return try await analyze(source) } catch { return NoetSpeechResult(kind: "failed", note: error.localizedDescription) }
        }
        #endif
        return NoetSpeechResult(kind: "unsupported")
    }

    #if compiler(>=6.2)
    @available(macOS 26.0, iOS 26.0, *)
    private static func analyze(_ url: URL) async throws -> NoetSpeechResult {
        guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale.current) else {
            return NoetSpeechResult(kind: "unsupported", note: "no speech model for \(Locale.current.identifier)")
        }
        let transcriber = SpeechTranscriber(locale: locale, preset: .transcription)
        if let install = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            try await install.downloadAndInstall()
        }
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        let words = Task {
            var all = ""
            for try await part in transcriber.results { all += String(part.text.characters) }
            return all
        }
        do {
            if let end = try await analyzer.analyzeSequence(from: AVAudioFile(forReading: url)) {
                try await analyzer.finalizeAndFinish(through: end)
            } else {
                await analyzer.cancelAndFinishNow()
            }
        } catch {
            words.cancel()
            throw error
        }
        let text = try await words.value.trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? NoetSpeechResult(kind: "silent") : NoetSpeechResult(kind: "text", text: text)
    }
    #endif
}
