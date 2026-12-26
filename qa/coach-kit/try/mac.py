"""The Mac-only parts that need no camera and no call: run on GitHub's Mac."""
import os, sys, time; from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent)); import kit, cam
import Quartz, AVFoundation as AV, CoreMedia, libdispatch
print(kit.machine()); f = kit.footprint(os.getpid()); assert .005 < f < 1, f; print("footprint", f, "swap", kit.swap_mb(), "heat", kit.heat(), "pressure", kit.sysctl("kern.memorystatus_vm_pressure_level")); assert kit.heat() in (0, 1, 2, 3)
ok, px = Quartz.CVPixelBufferCreate(None, 1280, 720, Quartz.kCVPixelFormatType_32BGRA, None, None); assert ok == 0
cam.look(px); T = []
for _ in range(10): t = time.perf_counter(); n = cam.look(px); T.append((time.perf_counter() - t) * 1000)
print("one 1280x720 look for a face:", round(sorted(T)[5], 1), "ms;", n, "faces in an empty picture"); assert n == 0
print("camera permission here:", AV.AVCaptureDevice.authorizationStatusForMediaType_(AV.AVMediaTypeVideo), "| camera:", AV.AVCaptureDevice.defaultDeviceWithMediaType_(AV.AVMediaTypeVideo))
s = AV.AVCaptureSession.alloc().init(); o = AV.AVCaptureVideoDataOutput.alloc().init(); assert s.canAddOutput_(o); q = libdispatch.dispatch_queue_create(b"try", None); print("session and queue made", bool(q))
# one frame handed over the way macOS does it: through the delegate's own Objective-C entry
o.setSampleBufferDelegate_queue_(e := cam.eye(), q); print("delegate:", type(e).captureOutput_didOutputSampleBuffer_fromConnection_.signature)
ok, fmt = CoreMedia.CMVideoFormatDescriptionCreateForImageBuffer(None, px, None); assert ok == 0
t = CoreMedia.CMSampleTimingInfo(CoreMedia.CMTimeMake(1, 30), CoreMedia.CMTimeMake(0, 30), CoreMedia.kCMTimeInvalid); ok, buf = CoreMedia.CMSampleBufferCreateReadyWithImageBuffer(None, px, fmt, t, None); assert ok == 0, ok
e.captureOutput_didOutputSampleBuffer_fromConnection_(o, buf, None); assert (e.n, len(e.ms), e.face) == (1, 1, [0]), (e.n, e.ms, e.face); print("a frame went through")
