// noet-speech: the desktop app's on-device transcriber, run by ai.rs as a separate process so a
// decoder or engine that crashes or stalls cannot take the app down.
//   noet-speech --status   → {"available":true}
//   noet-speech <file>     → {"kind":"text","text":"…","note":""}
import Foundation

func emit<T: Encodable>(_ value: T) -> Never {
    FileHandle.standardOutput.write((try? JSONEncoder().encode(value)) ?? Data("{}".utf8))
    exit(0)
}

let args = CommandLine.arguments.dropFirst()
guard args.count == 1, let first = args.first else { exit(2) }
if first == "--status" { emit(["available": NoetSpeech.available]) }
Task { emit(await NoetSpeech.transcribe(URL(fileURLWithPath: first))) }
dispatchMain()
