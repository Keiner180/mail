import crypto from "crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12; // 96 bits for GCM

function getEncryptionKey(): Buffer {
  const keyHex = process.env.ENCRYPTION_KEY;
  if (!keyHex) {
    throw new Error("ENCRYPTION_KEY environment variable is not configured");
  }
  const key = Buffer.from(keyHex, "hex");
  if (key.length !== 32) {
    // If not 32 bytes hex, derive 32 bytes via sha256
    return crypto.createHash("sha256").update(keyHex).digest();
  }
  return key;
}

/**
 * Builds an Additional Authenticated Data (AAD) context string binding encrypted
 * tokens strictly to a specific user, provider, and account email.
 */
export function buildAccountAad(
  userId: string,
  provider: string,
  email: string
): string {
  return `${userId}:${provider.toLowerCase().trim()}:${email.toLowerCase().trim()}`;
}

/**
 * Encrypts a string using AES-256-GCM (legacy v1 format: iv:authTag:ciphertext)
 */
export function encryptText(plaintext: string): string {
  if (!plaintext) return "";
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  let encrypted = cipher.update(plaintext, "utf8", "hex");
  encrypted += cipher.final("hex");
  const authTag = cipher.getAuthTag().toString("hex");

  return `${iv.toString("hex")}:${authTag}:${encrypted}`;
}

/**
 * Decrypts a ciphertext encrypted with AES-256-GCM (legacy v1 format)
 */
export function decryptText(encryptedValue: string): string {
  if (!encryptedValue) return "";
  const parts = encryptedValue.split(":");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted format");
  }

  const [ivHex, authTagHex, cipherHex] = parts;
  if (!ivHex || !authTagHex || !cipherHex) {
    throw new Error("Invalid encrypted components");
  }

  const key = getEncryptionKey();
  const iv = Buffer.from(ivHex, "hex");
  const authTag = Buffer.from(authTagHex, "hex");
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);

  let decrypted = decipher.update(cipherHex, "hex", "utf8");
  decrypted += decipher.final("utf8");
  return decrypted;
}

/**
 * Encrypts a string using AES-256-GCM bound to an AAD context (v2 format: v2:iv:authTag:ciphertext).
 * Guarantees cryptographic isolation per user/provider/account.
 */
export function encryptScopedText(plaintext: string, aadContext: string): string {
  if (!plaintext) return "";
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(aadContext, "utf8"));

  let encrypted = cipher.update(plaintext, "utf8", "hex");
  encrypted += cipher.final("hex");
  const authTag = cipher.getAuthTag().toString("hex");

  return `v2:${iv.toString("hex")}:${authTag}:${encrypted}`;
}

/**
 * Decrypts an AAD-bound v2 ciphertext (falling back to legacy v1 format for existing accounts).
 */
export function decryptScopedText(encryptedValue: string, aadContext: string): string {
  if (!encryptedValue) return "";
  if (!encryptedValue.startsWith("v2:")) {
    return decryptText(encryptedValue);
  }

  const parts = encryptedValue.split(":");
  if (parts.length !== 4 || parts[0] !== "v2") {
    throw new Error("Invalid v2 encrypted format");
  }

  const [, ivHex, authTagHex, cipherHex] = parts;
  if (!ivHex || !authTagHex || !cipherHex) {
    throw new Error("Invalid v2 encrypted components");
  }

  const key = getEncryptionKey();
  const iv = Buffer.from(ivHex, "hex");
  const authTag = Buffer.from(authTagHex, "hex");
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAAD(Buffer.from(aadContext, "utf8"));
  decipher.setAuthTag(authTag);

  let decrypted = decipher.update(cipherHex, "hex", "utf8");
  decrypted += decipher.final("utf8");
  return decrypted;
}

/**
 * Extracts real keyId, IV, and authTag metadata from an encrypted envelope.
 */
export function parseEncryptedEnvelope(encryptedValue: string): {
  keyId: string;
  iv: string;
  authTag: string;
} {
  if (!encryptedValue) {
    return { keyId: "v2-aad", iv: "", authTag: "" };
  }
  const parts = encryptedValue.split(":");
  if (parts[0] === "v2" && parts.length === 4) {
    return {
      keyId: "v2-aad",
      iv: parts[1] || "",
      authTag: parts[2] || "",
    };
  }
  if (parts.length === 3) {
    return {
      keyId: "v1",
      iv: parts[0] || "",
      authTag: parts[1] || "",
    };
  }
  return { keyId: "v1", iv: "", authTag: "" };
}

/**
 * Creates a secure random token hex string
 */
export function generateRandomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("hex");
}

/**
 * Hashes a token using SHA-256 for fast indexed lookups
 */
export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}
