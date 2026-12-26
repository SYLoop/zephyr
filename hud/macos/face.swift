// Whether the owner's face is in the camera's picture (docs/hud.md, "The coach"), for src/face.rs. A
// picture every two seconds is looked at for a face and dropped: whose it is, where it looks and how
// it feels are not asked. Nothing is recorded, written or sent.
import AVFoundation
import Vision

private var session: AVCaptureSession?
private var eye: Eye?

/// The faces in a picture that are more than half inside it; -1 when it could not be looked at.
private func faces(_ handler: VNImageRequestHandler) -> Int32 {
    let ask = VNDetectFaceRectanglesRequest()
    guard (try? handler.perform([ask])) != nil else { return -1 }
    let inside = (ask.results ?? []).filter { face in
        let box = face.boundingBox
        return (0.02...0.98).contains(box.midX) && (0.02...0.98).contains(box.midY)
    }
    return Int32(inside.count)
}

private final class Eye: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    let seen: @convention(c) (Int32) -> Void
    var last = Date.distantPast
    init(_ seen: @escaping @convention(c) (Int32) -> Void) { self.seen = seen }

    func captureOutput(_ output: AVCaptureOutput, didOutput picture: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard Date().timeIntervalSince(last) >= 2, let pixels = CMSampleBufferGetImageBuffer(picture) else { return }
        last = Date()
        seen(faces(VNImageRequestHandler(cvPixelBuffer: pixels, options: [:])))
    }
}

/// 0: allowed, 1: not, 2: macOS has not asked yet.
@_cdecl("zephyr_face_allowed")
public func faceAllowed() -> Int32 {
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .authorized: return 0
    case .notDetermined: return 2
    default: return 1
    }
}

@_cdecl("zephyr_face_ask")
public func faceAsk() {
    AVCaptureDevice.requestAccess(for: .video) { _ in }
}

/// 1 while another app, the call, has the camera on. The owner who turned it off there is not looked
/// at here.
@_cdecl("zephyr_face_shared")
public func faceShared() -> Int32 {
    guard let camera = AVCaptureDevice.default(for: .video) else { return 0 }
    return camera.isInUseByAnotherApplication ? 1 : 0
}

/// Looks until `zephyr_face_stop`: `seen` gets the number of faces about every two seconds, on a
/// thread of the system's. The camera's own format is left as the call has it.
@_cdecl("zephyr_face_start")
public func faceStart(_ seen: @escaping @convention(c) (Int32) -> Void) -> Int32 {
    faceStop()
    guard let camera = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: camera) else { return 1 }
    let (new, output, looks) = (AVCaptureSession(), AVCaptureVideoDataOutput(), Eye(seen))
    guard new.canAddInput(input), new.canAddOutput(output) else { return 1 }
    new.addInput(input)
    output.alwaysDiscardsLateVideoFrames = true
    output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
                            kCVPixelBufferWidthKey as String: 320, kCVPixelBufferHeightKey as String: 180]
    output.setSampleBufferDelegate(looks, queue: DispatchQueue(label: "zephyr.face", qos: .utility))
    new.addOutput(output)
    new.startRunning()
    (session, eye) = (new, looks)
    return new.isRunning ? 0 : 1
}

@_cdecl("zephyr_face_stop")
public func faceStop() {
    session?.stopRunning()
    (session, eye) = (nil, nil)
}

/// For the test: the faces in a plain grey picture.
@_cdecl("zephyr_face_blank")
public func faceBlank() -> Int32 {
    var pixels: CVPixelBuffer?
    guard CVPixelBufferCreate(nil, 320, 180, kCVPixelFormatType_32BGRA, nil, &pixels) == kCVReturnSuccess, let pixels else { return -1 }
    CVPixelBufferLockBaseAddress(pixels, [])
    memset(CVPixelBufferGetBaseAddress(pixels), 128, CVPixelBufferGetDataSize(pixels))
    CVPixelBufferUnlockBaseAddress(pixels, [])
    return faces(VNImageRequestHandler(cvPixelBuffer: pixels, options: [:]))
}
