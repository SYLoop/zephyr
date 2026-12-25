"""Opens the camera beside Chrome three times, 15 s each, as the coach would: no format, preset or lock is set, and two frames a second are looked at. No picture is kept."""
import json, sys, time, urllib.request
from pathlib import Path


def look(px):
    """How many faces macOS sees in one frame."""
    import Vision
    q = Vision.VNDetectFaceRectanglesRequest.alloc().init(); h = Vision.VNImageRequestHandler.alloc().initWithCVPixelBuffer_options_(px, None); ok, err = h.performRequests_error_([q], None)
    if not ok: raise OSError(err)
    return len(q.results() or [])


def eye():
    """Takes the camera's frames: counts them all, looks at two a second, keeps none."""
    import CoreMedia, objc
    from Foundation import NSObject
    if hasattr(eye, "it"): return eye.it.alloc().init()

    class Eye(NSObject, protocols=[objc.protocolNamed("AVCaptureVideoDataOutputSampleBufferDelegate")]):
        def init(self): self = objc.super(Eye, self).init(); self.n, self.last, self.ms, self.face = 0, 0, [], []; return self

        def captureOutput_didOutputSampleBuffer_fromConnection_(self, out, buf, con):
            self.n += 1
            if time.time() - self.last < .5: return
            self.last = time.time(); t = time.perf_counter(); f = look(CoreMedia.CMSampleBufferGetImageBuffer(buf)); self.ms.append((time.perf_counter() - t) * 1000); self.face.append(f)

    eye.it = Eye; return Eye.alloc().init()


def main(port):
    import AVFoundation as AV, CoreMedia, Vision, Quartz
    from Foundation import NSRunLoop, NSDate
    from libdispatch import dispatch_queue_create

    def say(**k): k["t"] = time.time(); print(k); urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{port}/cam", json.dumps(k).encode(), {"Content-Type": "application/json"}), timeout=5).read()
    def wait(s): NSRunLoop.currentRunLoop().runUntilDate_(NSDate.dateWithTimeIntervalSinceNow_(s))

    state = AV.AVCaptureDevice.authorizationStatusForMediaType_(AV.AVMediaTypeVideo)
    if state == 0:
        said = []; AV.AVCaptureDevice.requestAccessForMediaType_completionHandler_(AV.AVMediaTypeVideo, lambda ok: said.append(ok)); print("macOS asks for the camera now: press Allow.")
        for _ in range(120):
            wait(1)
            if said: break
        state = AV.AVCaptureDevice.authorizationStatusForMediaType_(AV.AVMediaTypeVideo)
    if state != 3: say(what="why", why=f"no permission ({state})"); return
    dev = AV.AVCaptureDevice.defaultDeviceWithMediaType_(AV.AVMediaTypeVideo)
    if dev is None: say(what="why", why="no camera"); return
    size = lambda: tuple(int(v) for v in (lambda d: (d.width, d.height))(CoreMedia.CMVideoFormatDescriptionGetDimensions(dev.activeFormat().formatDescription())))
    wait(20)
    for i in range(3):
        was = size(); s = AV.AVCaptureSession.alloc().init(); inp, err = AV.AVCaptureDeviceInput.deviceInputWithDevice_error_(dev, None)
        if inp is None or not s.canAddInput_(inp): say(what="why", why=f"cannot open: {err}"); return
        s.addInput_(inp); out = AV.AVCaptureVideoDataOutput.alloc().init(); out.setAlwaysDiscardsLateVideoFrames_(True); e = eye()
        out.setSampleBufferDelegate_queue_(e, dispatch_queue_create(b"zephyr.kit", None)); s.addOutput_(out); say(what="open"); s.startRunning(); wait(15); s.stopRunning()
        ms = sorted(e.ms); say(what="close", frames=e.n, face=sum(f > 0 for f in e.face), looked=len(ms), ms=round(ms[len(ms) // 2], 1) if ms else None, was=was, now=size()); wait(8)
    urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{port}/done", b"{}"), timeout=5).read(); print("Done. This window can be closed.")


if __name__ == "__main__": main(int(sys.argv[1]))
