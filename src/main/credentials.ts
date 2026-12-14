import { safeStorage } from "electron";

async function canEncrypt() {
  // Electron's Linux fallback uses a public, fixed password.
  return (
    (await safeStorage.isAsyncEncryptionAvailable()) &&
    (process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text")
  );
}

export async function protect(token: string) {
  try {
    if (await canEncrypt()) return (await safeStorage.encryptStringAsync(token)).toString("base64");
  } catch {
    /* No keyring. Retain the token only for this launch. */
  }
  return undefined;
}

export async function unlock(secret?: string) {
  try {
    if (secret && (await canEncrypt()))
      return (await safeStorage.decryptStringAsync(Buffer.from(secret, "base64"))).result;
  } catch {
    /* The user can pair again if the system keychain was reset. */
  }
  return undefined;
}
