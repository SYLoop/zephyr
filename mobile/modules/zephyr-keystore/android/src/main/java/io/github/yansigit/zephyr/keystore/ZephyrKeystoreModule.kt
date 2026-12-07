package io.github.yansigit.zephyr.keystore

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec

/**
 * The app's WebAuthn authenticator key: an EC P-256 key that never leaves AndroidKeyStore and
 * can only sign after the user passes BiometricPrompt for that one signature.
 *
 * Authorization choice: per-use (timeout 0) with AUTH_BIOMETRIC_STRONG | AUTH_DEVICE_CREDENTIAL
 * on API 30+. Per-use binds the prompt to a CryptoObject, so the signature itself is gated, not
 * merely a time window afterwards. The device credential is allowed because it is also a user
 * verification (something the user knows), it keeps the key usable when no fingerprint/face is
 * enrolled or a biometric is locked out, and since a PIN holder could enrol a new finger anyway,
 * invalidating on enrolment (setInvalidatedByBiometricEnrollment(true)) would add no security and
 * would destroy the passkey whenever the owner adds a finger. Below API 30 the key is biometric
 * only (the CryptoObject cannot be combined with device credential there).
 */
class ZephyrKeystoreModule : Module() {
  private val provider = "AndroidKeyStore"
  private val api30 = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
  private val authenticators get() = if (api30) BIOMETRIC_STRONG or DEVICE_CREDENTIAL else BIOMETRIC_STRONG

  private fun store(): KeyStore = KeyStore.getInstance(provider).apply { load(null) }
  private fun b64(b: ByteArray) = Base64.encodeToString(b, Base64.NO_WRAP or Base64.NO_PADDING or Base64.URL_SAFE)
  private fun fixed(n: BigInteger): ByteArray {
    val raw = n.toByteArray().dropWhile { it == 0.toByte() }.toByteArray()
    return ByteArray(32 - raw.size) + raw
  }

  private fun spec(alias: String, strongBox: Boolean): KeyGenParameterSpec {
    val b = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
      .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
      .setDigests(KeyProperties.DIGEST_SHA256)
      .setUserAuthenticationRequired(true)
      .setInvalidatedByBiometricEnrollment(false)
    if (api30) {
      b.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
    } else {
      @Suppress("DEPRECATION")
      b.setUserAuthenticationValidityDurationSeconds(-1)
    }
    if (strongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) b.setIsStrongBoxBacked(true)
    return b.build()
  }

  private fun generate(alias: String, strongBox: Boolean) {
    val gen = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, provider)
    gen.initialize(spec(alias, strongBox))
    gen.generateKeyPair()
  }

  private fun publicOf(alias: String): Map<String, String> {
    val pub = store().getCertificate(alias).publicKey as ECPublicKey
    return mapOf("x" to b64(fixed(pub.w.affineX)), "y" to b64(fixed(pub.w.affineY)))
  }

  override fun definition() = ModuleDefinition {
    Name("ZephyrKeystore")

    // "none" | "weak" | "ready": whether BiometricPrompt can verify the user at all.
    Function("availability") {
      val ctx = appContext.reactContext ?: return@Function "none"
      when (BiometricManager.from(ctx).canAuthenticate(authenticators)) {
        BiometricManager.BIOMETRIC_SUCCESS -> "ready"
        BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "none_enrolled"
        else -> "none"
      }
    }

    Function("hasKey") { alias: String -> store().containsAlias(alias) }

    Function("deleteKey") { alias: String -> if (store().containsAlias(alias)) store().deleteEntry(alias) }

    // Makes (or replaces) the key and returns the public point's coordinates, base64url.
    AsyncFunction("createKey") { alias: String ->
      val ks = store()
      if (ks.containsAlias(alias)) ks.deleteEntry(alias)
      try {
        generate(alias, true)
      } catch (e: StrongBoxUnavailableException) {
        generate(alias, false)
      } catch (e: Exception) {
        // Some devices throw a ProviderException instead when StrongBox is missing.
        if (ks.containsAlias(alias)) ks.deleteEntry(alias)
        generate(alias, false)
      }
      publicOf(alias)
    }

    AsyncFunction("sign") { alias: String, data: String, title: String, promise: Promise ->
      val activity = appContext.currentActivity as? FragmentActivity
        ?: return@AsyncFunction promise.reject(CodedException("E_NO_ACTIVITY", "no foreground activity", null))
      val signature = try {
        val key = store().getKey(alias, null) as? PrivateKey
          ?: return@AsyncFunction promise.reject(CodedException("E_NO_KEY", "no passkey on this device", null))
        Signature.getInstance("SHA256withECDSA").apply { initSign(key) }
      } catch (e: KeyPermanentlyInvalidatedException) {
        return@AsyncFunction promise.reject(CodedException("E_KEY_INVALIDATED", "the passkey was invalidated", e))
      } catch (e: Exception) {
        return@AsyncFunction promise.reject(CodedException("E_KEY", e.message ?: "key error", e))
      }
      val message = Base64.decode(data, Base64.URL_SAFE)
      activity.runOnUiThread {
        val prompt = BiometricPrompt(
          activity,
          ContextCompat.getMainExecutor(activity),
          object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
              try {
                val s = result.cryptoObject!!.signature!!
                s.update(message)
                promise.resolve(b64(s.sign()))
              } catch (e: Exception) {
                promise.reject(CodedException("E_SIGN", e.message ?: "sign failed", e))
              }
            }

            override fun onAuthenticationError(code: Int, msg: CharSequence) {
              val cancelled = code == BiometricPrompt.ERROR_USER_CANCELED ||
                code == BiometricPrompt.ERROR_NEGATIVE_BUTTON || code == BiometricPrompt.ERROR_CANCELED
              promise.reject(CodedException(if (cancelled) "E_CANCELLED" else "E_AUTH", msg.toString(), null))
            }
          },
        )
        val info = BiometricPrompt.PromptInfo.Builder()
          .setTitle(title)
          .setAllowedAuthenticators(authenticators)
          .setConfirmationRequired(false)
        if (!api30) info.setNegativeButtonText("Cancel")
        try {
          prompt.authenticate(info.build(), BiometricPrompt.CryptoObject(signature))
        } catch (e: Exception) {
          promise.reject(CodedException("E_AUTH", e.message ?: "cannot authenticate", e))
        }
      }
    }
  }
}
