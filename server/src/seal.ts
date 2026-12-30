// AES-GCM for secrets kept in the Durable Object. The key comes from MOG_TOKEN, a high-entropy server secret, so
// rotating the token makes everything sealed with the old one unreadable. No route returns an unsealed value.
const encoder = new TextEncoder();
const encode = (data: Uint8Array) => btoa(String.fromCharCode(...data));
const decode = (s: string) => Uint8Array.from(atob(s), (x) => x.charCodeAt(0));

export type Sealed = { iv: string; data: string };

async function key(token: string, info: string) {
  if (!token) throw Error("missing access");
  const source = await crypto.subtle.importKey("raw", encoder.encode(token), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: encoder.encode("MOG OPS"), info: encoder.encode(info) },
    source,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** `info` separates kinds of secrets, `slot` ties the ciphertext to the place it is stored in. */
export async function seal(value: unknown, token: string, info: string, slot: string): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const result = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(slot) }, await key(token, info), encoder.encode(JSON.stringify(value)));
  return { iv: encode(iv), data: encode(new Uint8Array(result)) };
}

export async function unseal<T>(value: Sealed, token: string, info: string, slot: string): Promise<T | undefined> {
  try {
    const bytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode(value.iv), additionalData: encoder.encode(slot) }, await key(token, info), decode(value.data));
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch {
    return undefined;
  }
}
