import CoreGraphics
import Foundation
import ImageIO

struct DanFrameImage: Sendable {
    let image: CGImage
    let rgba: [UInt8]
}

@MainActor
final class DanSprites {
    nonisolated static let side = 160

    private struct Motion: Decodable {
        struct Animation: Decodable {
            let asset: String
            let frameDurationMs: [Int]
        }
        struct Ambient: Decodable {
            struct Prop: Decodable {
                let asset: String
                let x: Int
                let y: Int
            }
            let transmitter: Prop
        }
        struct Board: Decodable { let asset: String }
        let board: Board
        let sharedIdle: String
        let ambient: Ambient
        let animations: [String: Animation]
    }

    private let directory: URL
    private var frames: [String: [DanFrameImage?]] = [:]

    init(directory: URL) { self.directory = directory }

    func prepare() async {
        let directory = directory
        frames = await Task.detached(priority: .userInitiated) { Self.decode(directory) }.value
    }

    func frame(file: String, index: Int) -> DanFrameImage? {
        guard let sheet = frames[file], sheet.indices.contains(index) else { return nil }
        return sheet[index]
    }

    nonisolated private static func decode(_ directory: URL) -> [String: [DanFrameImage?]] {
        guard let data = try? Data(contentsOf: directory.appendingPathComponent("motion.json")),
              let motion = try? JSONDecoder().decode(Motion.self, from: data) else { return [:] }
        let prop = motion.ambient.transmitter
        let transmitter = read(prop.asset, in: directory)
        let board = read(motion.board.asset, in: directory)
        let recline = motion.animations["recline"]?.asset
        var lengths = [motion.sharedIdle: 1]
        for animation in motion.animations.values {
            lengths[animation.asset] = animation.frameDurationMs.count
        }
        var frames: [String: [DanFrameImage?]] = [:]
        for (file, count) in lengths {
            guard let sheet = read(file, in: directory) else { continue }
            frames[file] = (0..<count).map { index in
                guard let cel = sheet.cropping(to: CGRect(x: index * side, y: 0, width: side, height: side)),
                      cel.width == side, cel.height == side else { return nil }
                let isReclining = file == recline
                return render(cel, board: board, reclining: isReclining,
                              layer: isReclining ? transmitter : nil, x: prop.x, y: prop.y)
            }
        }
        return frames
    }

    nonisolated static let boardBounds = CGRect(x: 78, y: 105, width: 52, height: 30)

    nonisolated private static func read(_ file: String, in directory: URL) -> CGImage? {
        guard let source = CGImageSourceCreateWithURL(directory.appendingPathComponent(file) as CFURL, nil) else { return nil }
        return CGImageSourceCreateImageAtIndex(source, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary)
    }

    nonisolated private static func render(_ cel: CGImage, board: CGImage?, reclining: Bool,
                                           layer: CGImage?, x: Int, y: Int) -> DanFrameImage? {
        let bounds = CGRect(x: 0, y: 0, width: side, height: side)
        guard let color = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8,
                                      bytesPerRow: side * 4, space: color,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue),
              let bytes = context.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
        context.draw(cel, in: bounds)
        var rgba = Array(UnsafeBufferPointer(start: bytes, count: side * side * 4))
        clearMatte(&rgba)
        rgba.withUnsafeBytes { context.data?.copyMemory(from: $0.baseAddress!, byteCount: $0.count) }
        guard let cutout = context.makeImage() else { return nil }
        context.clear(bounds)
        context.interpolationQuality = .none

        let disc = CGPath(ellipseIn: CGRect(x: 4, y: 3, width: 152, height: 152), transform: nil)
        context.addPath(disc)
        context.setFillColor(red: 8 / 255, green: 9 / 255, blue: 11 / 255, alpha: 1)
        context.fillPath()
        if let board { context.draw(board, in: boardBounds) }

        // Recline has a different head position and no wastebasket. Its chair
        // legs reach the basket's corner, so only allow that corner in the desk poses.
        context.addPath(disc)
        if reclining {
            context.addRect(CGRect(x: 12, y: 109, width: 66, height: 43))
        } else {
            context.addRect(CGRect(x: 17, y: 103, width: 74, height: 43))
            context.addRect(CGRect(x: 8, y: 12, width: 34, height: 35))
        }
        context.clip()
        context.draw(cutout, in: bounds)
        if let layer { context.draw(layer, in: CGRect(x: x, y: side - y - layer.height, width: layer.width, height: layer.height)) }
        rgba = Array(UnsafeBufferPointer(start: bytes, count: side * side * 4))
        guard let image = context.makeImage() else { return nil }
        return DanFrameImage(image: image, rgba: rgba)
    }

    // Flood only the exact exterior CRT matte, leaving interior black and
    // existing alpha intact. Clear RGBA together for premultiplied storage.
    nonisolated private static func clearMatte(_ rgba: inout [UInt8]) {
        var queue: [Int] = []
        func add(_ pixel: Int) {
            let i = pixel * 4
            guard rgba[i] == 8 && rgba[i + 1] == 9 && rgba[i + 2] == 11 && rgba[i + 3] == 255 else { return }
            rgba[i] = 0
            rgba[i + 1] = 0
            rgba[i + 2] = 0
            rgba[i + 3] = 0
            queue.append(pixel)
        }
        for x in 0..<side {
            add(x)
            add((side - 1) * side + x)
        }
        for y in 0..<side {
            add(y * side)
            add(y * side + side - 1)
        }
        var index = 0
        while index < queue.count {
            let pixel = queue[index]
            if pixel % side > 0 { add(pixel - 1) }
            if pixel % side < side - 1 { add(pixel + 1) }
            if pixel >= side { add(pixel - side) }
            if pixel < side * (side - 1) { add(pixel + side) }
            index += 1
        }
    }
}
