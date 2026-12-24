// The HUD's key on macOS (docs/hud.md): a P-256 key made in the Secure Enclave, which never leaves
// it and signs only after Touch ID or the login password. CryptoKit hands back an encrypted
// form of the key that only this Mac's enclave can use; the HUD keeps that in its own folder, so
// no keychain entitlement (which an unsigned app cannot have) is needed.
// Called from src/key.rs; every function returns 0, or one of the codes below.
import CryptoKit
import Foundation
import LocalAuthentication
import Security

private let unavailable: Int32 = 1
private let cancelled: Int32 = 2
private let failed: Int32 = 3
private let tooSmall: Int32 = 4

/// Copies `data` to `out`, which holds `len` bytes, and sets `len` to what was written.
private func give(_ data: Data, _ out: UnsafeMutablePointer<UInt8>, _ len: UnsafeMutablePointer<Int>) -> Bool {
    guard data.count <= len.pointee else { return false }
    data.copyBytes(to: out, count: data.count)
    len.pointee = data.count
    return true
}

@_cdecl("zephyr_enclave_available")
public func available() -> Int32 {
    SecureEnclave.isAvailable ? 0 : unavailable
}

/// Makes a key: its encrypted form in `blob`, its public point (65 bytes, uncompressed) in `point`.
@_cdecl("zephyr_enclave_create")
public func create(
    _ blob: UnsafeMutablePointer<UInt8>, _ blobLen: UnsafeMutablePointer<Int>,
    _ point: UnsafeMutablePointer<UInt8>, _ pointLen: UnsafeMutablePointer<Int>
) -> Int32 {
    guard SecureEnclave.isAvailable else { return unavailable }
    guard let access = SecAccessControlCreateWithFlags(
        nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .userPresence], nil)
    else { return failed }
    guard let key = try? SecureEnclave.P256.Signing.PrivateKey(accessControl: access) else { return failed }
    let stored = give(key.dataRepresentation, blob, blobLen)
    return stored && give(key.publicKey.x963Representation, point, pointLen) ? 0 : tooSmall
}

/// Signs `message` (ES256: over its SHA-256) with the key in `blob`, once the owner confirmed.
/// macOS shows `reason` in its own dialog. Blocks until then: never call it on the main thread.
@_cdecl("zephyr_enclave_sign")
public func sign(
    _ blob: UnsafePointer<UInt8>, _ blobLen: Int,
    _ message: UnsafePointer<UInt8>, _ messageLen: Int,
    _ reason: UnsafePointer<CChar>,
    _ signature: UnsafeMutablePointer<UInt8>, _ signatureLen: UnsafeMutablePointer<Int>
) -> Int32 {
    guard SecureEnclave.isAvailable else { return unavailable }
    let context = LAContext()
    context.localizedReason = String(cString: reason)
    do {
        let key = try SecureEnclave.P256.Signing.PrivateKey(
            dataRepresentation: Data(bytes: blob, count: blobLen), authenticationContext: context)
        let made = try key.signature(for: Data(bytes: message, count: messageLen))
        return give(made.derRepresentation, signature, signatureLen) ? 0 : tooSmall
    } catch let error as LAError where [.userCancel, .appCancel, .systemCancel].contains(error.code) {
        return cancelled
    } catch {
        // CryptoKit may wrap the dialog's Cancel in an error of its own.
        let inner = (error as NSError).userInfo[NSUnderlyingErrorKey] as? NSError
        let wrapped = [error as NSError, inner].compactMap { $0 }
        return wrapped.contains { $0.domain == LAError.errorDomain && $0.code == LAError.userCancel.rawValue }
            ? cancelled : failed
    }
}
