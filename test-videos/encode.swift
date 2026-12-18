import AVFoundation
import AppKit
import CoreVideo
import ImageIO

let args = CommandLine.arguments
guard args.count == 3 else {
    fputs("usage: encode frames.txt out.mp4\n", stderr)
    exit(1)
}
let list = try String(contentsOfFile: args[1], encoding: .utf8)
    .split(separator: "\n")
    .map { String($0) }
    .filter { !$0.isEmpty }
guard let firstURL = list.first.flatMap({ URL(string: $0) }),
      let src = CGImageSourceCreateWithURL(firstURL as CFURL, nil),
      let first = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
    fputs("no frames\n", stderr)
    exit(1)
}
let width = first.width
let height = first.height
let out = URL(fileURLWithPath: args[2])
try? FileManager.default.removeItem(at: out)
let writer = try AVAssetWriter(outputURL: out, fileType: .mp4)
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
    AVVideoCodecKey: AVVideoCodecType.h264,
    AVVideoWidthKey: width,
    AVVideoHeightKey: height,
    AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 1_200_000]
])
input.expectsMediaDataInRealTime = false
let attrs: [String: Any] = [
    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32ARGB,
    kCVPixelBufferWidthKey as String: width,
    kCVPixelBufferHeightKey as String: height,
    kCVPixelBufferCGImageCompatibilityKey as String: true,
    kCVPixelBufferCGBitmapContextCompatibilityKey as String: true
]
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: attrs)
writer.add(input)
writer.startWriting()
writer.startSession(atSourceTime: .zero)

func pixelBuffer(from image: CGImage) -> CVPixelBuffer? {
    var pb: CVPixelBuffer?
    CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32ARGB, attrs as CFDictionary, &pb)
    guard let pb else { return nil }
    CVPixelBufferLockBaseAddress(pb, [])
    defer { CVPixelBufferUnlockBaseAddress(pb, []) }
    guard let ctx = CGContext(
        data: CVPixelBufferGetBaseAddress(pb),
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: CVPixelBufferGetBytesPerRow(pb),
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue
    ) else { return nil }
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    return pb
}

let scale: Double = 600
var index = 0
let step = CMTime(value: 1, timescale: 2) // 2 frames per second, matching capture pace
for item in list {
    guard let url = URL(string: item),
          let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
          let buffer = pixelBuffer(from: image) else { continue }
    while !input.isReadyForMoreMediaData { Thread.sleep(forTimeInterval: 0.01) }
    let when = CMTime(value: CMTimeValue(index), timescale: 2)
    if !adaptor.append(buffer, withPresentationTime: when) {
        fputs("append failed \(writer.error?.localizedDescription ?? "")\n", stderr)
        exit(1)
    }
    index += 1
    _ = scale
}
input.markAsFinished()
let done = DispatchSemaphore(value: 0)
writer.finishWriting { done.signal() }
done.wait()
if writer.status != .completed {
    fputs("encode failed \(writer.error?.localizedDescription ?? "")\n", stderr)
    exit(1)
}
print("frames \(index)")
