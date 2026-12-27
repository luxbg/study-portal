// ocr <image>...  -> one JSON line per image: {"lines":[...]} top to bottom (Apple Vision, on-device)
import Foundation
import Vision

for path in CommandLine.arguments.dropFirst() {
    var lines: [String] = []
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.automaticallyDetectsLanguage = true
    try? VNImageRequestHandler(url: URL(fileURLWithPath: path)).perform([request])
    let found = (request.results ?? []).sorted {
        abs($0.boundingBox.midY - $1.boundingBox.midY) > 0.012
            ? $0.boundingBox.midY > $1.boundingBox.midY : $0.boundingBox.minX < $1.boundingBox.minX
    }
    for o in found { if let t = o.topCandidates(1).first?.string { lines.append(t) } }
    let data = try! JSONSerialization.data(withJSONObject: ["lines": lines])
    print(String(data: data, encoding: .utf8)!)
}
