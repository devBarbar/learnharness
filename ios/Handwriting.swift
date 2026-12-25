import PencilKit
import Vision

/// Reads the name of a chapter from its pen strokes. On the device, so it is free and works offline.
enum Handwriting {
    /// Strokes in the units of a notebook page (1600 across). Empty if nothing in them is readable.
    static func text(_ strokes: [[[Double]]]) async -> String {
        // Recognition expects writing the size it has on paper.
        let lines = strokes.map { smooth($0.map { CGPoint(x: $0[0] / 2, y: $0[1] / 2) }) }.filter { !$0.isEmpty }
        guard !lines.isEmpty else { return "" }
        if #available(iOS 27, *) {
            let recognizer = PKStrokeRecognizer(preferredLanguages: [.init(identifier: "de"), .init(identifier: "en")])
            await recognizer.updateDrawing(drawing(lines))
            if let text = await recognizer.recognizedText(), !text.isEmpty { return text }
        }
        return await Task.detached { read(picture(lines)) }.value
    }

    /// The web page gets the pen's place in whole pixels. These steps would look like corners in the writing.
    private static func smooth(_ points: [CGPoint]) -> [CGPoint] {
        var kept: [CGPoint] = []
        for point in points where kept.last.map({ hypot($0.x - point.x, $0.y - point.y) > 0.6 }) ?? true { kept.append(point) }
        return kept.indices.map { i in
            let (a, b, c) = (kept[max(0, i - 1)], kept[i], kept[min(kept.count - 1, i + 1)])
            return CGPoint(x: (a.x + 2 * b.x + c.x) / 4, y: (a.y + 2 * b.y + c.y) / 4)
        }
    }

    /// Recognition also goes by the pen's pace, which the page does not store: this one is even.
    private static func drawing(_ lines: [[CGPoint]]) -> PKDrawing {
        var start = Date(timeIntervalSinceNow: -600)
        return PKDrawing(strokes: lines.map { line in
            let points = (line.count == 1 ? [line[0], CGPoint(x: line[0].x + 0.5, y: line[0].y + 0.5)] : line).enumerated().map { i, point in
                PKStrokePoint(location: point, timeOffset: Double(i) * 0.008, size: CGSize(width: 2.5, height: 2.5),
                              opacity: 1, force: 1, azimuth: 0, altitude: .pi / 3)
            }
            start += Double(points.count) * 0.008 + 0.15
            return PKStroke(ink: PKInk(.pen, color: .black), path: PKStrokePath(controlPoints: points, creationDate: start))
        })
    }

    private static func picture(_ lines: [[CGPoint]]) -> CGImage? {
        let path = UIBezierPath()
        for line in lines {
            path.move(to: line[0])
            for point in line.count == 1 ? line : Array(line.dropFirst()) { path.addLine(to: point) }
        }
        path.lineWidth = 2.5
        path.lineCapStyle = .round
        path.lineJoinStyle = .round
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        return UIGraphicsImageRenderer(bounds: path.bounds.insetBy(dx: -30, dy: -30), format: format).image { context in
            UIColor.white.setFill()
            context.fill(context.format.bounds)
            path.stroke()
        }.cgImage
    }

    /// Before iOS 27 only the picture can be read. It gets more words wrong.
    private static func read(_ picture: CGImage?) -> String {
        guard let picture else { return "" }
        let request = VNRecognizeTextRequest()
        request.recognitionLanguages = ["de-DE", "en-US"]
        try? VNImageRequestHandler(cgImage: picture).perform([request])
        return (request.results ?? []).sorted { $0.boundingBox.minX < $1.boundingBox.minX }
            .compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ")
    }
}
