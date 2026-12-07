import ExpoModulesCore
import LocalAuthentication
import Security

/**
 The app's WebAuthn authenticator key on iOS: an EC P-256 key made inside the Secure Enclave,
 which never leaves it and signs only after the user passes Face ID, Touch ID or the device
 passcode for that one signature (`.privateKeyUsage` + `.userPresence`), the same rule the
 Android module keeps with a per-use BiometricPrompt. `.userPresence` rather than
 `.biometryCurrentSet` so adding a face or finger does not destroy the passkey (anyone holding
 the passcode could add one anyway). `WhenPasscodeSetThisDeviceOnly`: no backup, no other
 device, and gone if the passcode is removed.

 The simulator has no Secure Enclave; there the key is an ordinary keychain key under the same
 access control, for development only.
 */
public class ZephyrKeystoreModule: Module {
  private func tag(_ alias: String) -> Data { Data(alias.utf8) }

  private func query(_ alias: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassKey,
      kSecAttrApplicationTag as String: tag(alias),
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
    ]
  }

  private func b64(_ d: Data) -> String {
    d.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }

  private func unb64(_ s: String) -> Data? {
    var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    while t.count % 4 != 0 { t += "=" }
    return Data(base64Encoded: t)
  }

  private func key(_ alias: String, context: LAContext? = nil) -> SecKey? {
    var q = query(alias)
    q[kSecReturnRef as String] = true
    if let context = context { q[kSecUseAuthenticationContext as String] = context }
    var item: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &item) == errSecSuccess, let found = item else { return nil }
    return (found as! SecKey)
  }

  private func delete(_ alias: String) {
    SecItemDelete(query(alias) as CFDictionary)
  }

  public func definition() -> ModuleDefinition {
    Name("ZephyrKeystore")

    // "ready" when the device can verify its owner; "none_enrolled" when it has no passcode,
    // which the key needs; "none" otherwise.
    Function("availability") { () -> String in
      var error: NSError?
      if LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) { return "ready" }
      return error?.code == LAError.passcodeNotSet.rawValue ? "none_enrolled" : "none"
    }

    Function("hasKey") { (alias: String) -> Bool in
      self.key(alias) != nil
    }

    Function("deleteKey") { (alias: String) in
      self.delete(alias)
    }

    // Makes (or replaces) the key and returns the public point's coordinates, base64url.
    AsyncFunction("createKey") { (alias: String) -> [String: String] in
      self.delete(alias)
      var error: Unmanaged<CFError>?
      guard let access = SecAccessControlCreateWithFlags(
        nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, [.privateKeyUsage, .userPresence], &error
      ) else {
        throw Exception(name: "E_KEY", description: "cannot make the key's access control", code: "E_KEY")
      }
      var attributes: [String: Any] = [
        kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
        kSecAttrKeySizeInBits as String: 256,
        kSecPrivateKeyAttrs as String: [
          kSecAttrIsPermanent as String: true,
          kSecAttrApplicationTag as String: self.tag(alias),
          kSecAttrAccessControl as String: access,
        ] as [String: Any],
      ]
      #if !targetEnvironment(simulator)
      attributes[kSecAttrTokenID as String] = kSecAttrTokenIDSecureEnclave
      #endif
      guard let priv = SecKeyCreateRandomKey(attributes as CFDictionary, &error),
            let pub = SecKeyCopyPublicKey(priv),
            let raw = SecKeyCopyExternalRepresentation(pub, &error) as Data?,
            raw.count == 65 else {
        self.delete(alias)
        throw Exception(name: "E_KEY", description: "the Secure Enclave did not make a key", code: "E_KEY")
      }
      // X9.63: 0x04, then x and y, 32 bytes each.
      return ["x": self.b64(raw.subdata(in: 1..<33)), "y": self.b64(raw.subdata(in: 33..<65))]
    }

    // Face ID, Touch ID or the passcode, then an ECDSA P-256/SHA-256 signature in DER (X9.62)
    // over the data: what a WebAuthn authenticator returns. Runs off the main thread, as the
    // keychain blocks while the system asks the user.
    AsyncFunction("sign") { (alias: String, data: String, title: String) -> String in
      guard let message = self.unb64(data) else {
        throw Exception(name: "E_SIGN", description: "the data is not base64url", code: "E_SIGN")
      }
      let context = LAContext()
      context.localizedReason = title
      guard let key = self.key(alias, context: context) else {
        throw Exception(name: "E_NO_KEY", description: "no passkey on this device", code: "E_NO_KEY")
      }
      var error: Unmanaged<CFError>?
      guard let sig = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256, message as CFData, &error) as Data? else {
        let e = error?.takeRetainedValue() as Error? as NSError?
        let cancelled = (e?.domain == NSOSStatusErrorDomain && e?.code == Int(errSecUserCanceled))
          || (e?.domain == LAErrorDomain && [LAError.userCancel.rawValue, LAError.systemCancel.rawValue, LAError.appCancel.rawValue].contains(e?.code ?? 0))
        throw cancelled
          ? Exception(name: "E_CANCELLED", description: "cancelled", code: "E_CANCELLED")
          : Exception(name: "E_AUTH", description: e?.localizedDescription ?? "cannot sign", code: "E_AUTH")
      }
      return self.b64(sig)
    }
  }
}
