// Runs in every page the HUD loads, before the page's own code, and does something only in the web
// app's: gives it `navigator.credentials`, which WKWebView has not, answered by the HUD's own key
// (src/key.rs). The page gets no IPC: a request leaves as a navigation to zephyr-hud://, which the
// core cancels and reads, and the answer comes back through `answer`.
(() => {
  const ORIGIN = "__ORIGIN__";
  if (!ORIGIN || location.origin !== ORIGIN || window.top !== window) return;

  const waiting = new Map();
  let next = 1;

  const b64 = (buffer) => {
    const bytes = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    let text = "";
    for (const byte of bytes) text += String.fromCharCode(byte);
    return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };
  const unb64 = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)).buffer;

  const leave = (what, message) => {
    location.href = "zephyr-hud://" + what + "/?" + encodeURIComponent(JSON.stringify(message));
  };
  const ask = (request) => new Promise((resolve, reject) => {
    const id = next++;
    waiting.set(id, { resolve, reject });
    leave("key", Object.assign({ id }, request));
  });
  // A navigation replaces one that has not left yet, so what is said in one go leaves as one
  // message, and the next waits until this one is out.
  let said = null;
  let busy = false;
  const speak = () => {
    busy = !!said;
    if (!said) return;
    leave("ui", said);
    said = null;
    setTimeout(speak, 100);
  };
  const tell = (message) => {
    said = Object.assign(said || {}, message);
    if (busy) return;
    busy = true;
    setTimeout(speak, 0);
  };
  const ids = (list) => (list || []).map((c) => b64(c.id));

  const credentials = {
    async create({ publicKey: o }) {
      const made = await ask({ kind: "create", challenge: b64(o.challenge), rpId: o.rp.id, user: b64(o.user.id), keys: ids(o.excludeCredentials) });
      return {
        type: "public-key",
        id: made.id,
        rawId: unb64(made.id),
        response: {
          clientDataJSON: unb64(made.clientDataJSON),
          getAuthenticatorData: () => unb64(made.authenticatorData),
          getPublicKey: () => unb64(made.publicKey),
          getPublicKeyAlgorithm: () => made.alg,
        },
      };
    },
    async get({ publicKey: o }) {
      const got = await ask({ kind: "get", challenge: b64(o.challenge), rpId: o.rpId, keys: ids(o.allowCredentials) });
      return {
        type: "public-key",
        id: got.id,
        rawId: unb64(got.id),
        response: {
          clientDataJSON: unb64(got.clientDataJSON),
          authenticatorData: unb64(got.authenticatorData),
          signature: unb64(got.signature),
          userHandle: got.userHandle ? unb64(got.userHandle) : null,
        },
      };
    },
  };
  Object.defineProperty(navigator, "credentials", { value: credentials });
  Object.defineProperty(window, "zephyrHud", {
    value: Object.freeze({
      // The HUD's own page (hud.js) says what it shows: `src/main.rs`, `Say`.
      tell,
      // This app can type into the HUD and sends the keys 1 to 9 while its list is up.
      types: true,
      answer(id, result, error) {
        const one = waiting.get(id);
        waiting.delete(id);
        if (one) error ? one.reject(new Error(error)) : one.resolve(result);
      },
    }),
  });
})();
