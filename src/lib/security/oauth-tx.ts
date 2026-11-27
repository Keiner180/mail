import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { encryptScopedText, decryptScopedText } from "@/lib/crypto";
import { createSignedOAuthState, verifySignedOAuthState } from "./csrf";

export const OAUTH_TX_COOKIE_NAME = "jabvox_oauth_tx";
const OAUTH_TX_TTL_SEC = 10 * 60; // 10 minutes
const OAUTH_TX_TTL_MS = OAUTH_TX_TTL_SEC * 1000;

export type OAuthProviderKey = "google" | "microsoft";

interface OAuthTransactionPayload {
  userId: string;
  provider: OAuthProviderKey;
  nonce: string;
  codeVerifier: string;
  exp: number;
}

export function generatePkcePair(): {
  codeVerifier: string;
  codeChallenge: string;
} {
  const codeVerifier = crypto.randomBytes(64).toString("base64url");
  const codeChallenge = crypto
    .createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");
  return { codeVerifier, codeChallenge };
}

function buildTxAad(userId: string, provider: OAuthProviderKey): string {
  return `oauth-tx:${userId}:${provider}`;
}

/**
 * Creates a single-use, encrypted, PKCE-bound OAuth 2.0 transaction tied to the authenticated user.
 */
export function createOAuthTransaction(
  userId: string,
  provider: OAuthProviderKey
): {
  state: string;
  codeChallenge: string;
  cookieValue: string;
} {
  const nonce = crypto.randomBytes(32).toString("hex");
  const { codeVerifier, codeChallenge } = generatePkcePair();
  const state = createSignedOAuthState(userId, nonce);

  const txPayload: OAuthTransactionPayload = {
    userId,
    provider,
    nonce,
    codeVerifier,
    exp: Date.now() + OAUTH_TX_TTL_MS,
  };

  const cookieValue = encryptScopedText(
    JSON.stringify(txPayload),
    buildTxAad(userId, provider)
  );

  return { state, codeChallenge, cookieValue };
}

export function setOAuthTxCookie<T extends NextResponse>(
  response: T,
  cookieValue: string
): T {
  response.cookies.set(OAUTH_TX_COOKIE_NAME, cookieValue, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api/auth",
    maxAge: OAUTH_TX_TTL_SEC,
  });
  return response;
}

export function clearOAuthTxCookie<T extends NextResponse>(response: T): T {
  response.cookies.set(OAUTH_TX_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api/auth",
    expires: new Date(0),
    maxAge: 0,
  });
  return response;
}

/**
 * Validates both the HMAC-signed OAuth state AND the encrypted HttpOnly transaction cookie
 * (including constant-time nonce match, user/provider binding, expiration, and PKCE verifier).
 */
export function readAndVerifyOAuthTransaction(
  req: NextRequest,
  userId: string,
  provider: OAuthProviderKey,
  state: string
): { valid: true; codeVerifier: string } | { valid: false; error: string } {
  const stateCheck = verifySignedOAuthState(state, userId);
  if (!stateCheck.valid || !stateCheck.nonce) {
    return {
      valid: false,
      error: stateCheck.error || "Estado de autorización OAuth inválido.",
    };
  }

  const rawTxCookie = req.cookies.get(OAUTH_TX_COOKIE_NAME)?.value;
  if (!rawTxCookie) {
    return {
      valid: false,
      error:
        "No se encontró la transacción OAuth activa en tu navegador. Por seguridad, inicia la vinculación nuevamente.",
    };
  }

  try {
    const decrypted = decryptScopedText(rawTxCookie, buildTxAad(userId, provider));
    const tx = JSON.parse(decrypted) as OAuthTransactionPayload;

    if (!tx || typeof tx !== "object") {
      return { valid: false, error: "Transacción OAuth corrupta." };
    }

    if (Date.now() > tx.exp) {
      return {
        valid: false,
        error: "La sesión de vinculación OAuth expiró. Intenta vincular de nuevo.",
      };
    }

    if (tx.userId !== userId || tx.provider !== provider) {
      return {
        valid: false,
        error: "La transacción OAuth no pertenece a tu sesión o proveedor actual.",
      };
    }

    const expectedNonceBuf = Buffer.from(tx.nonce || "", "utf8");
    const stateNonceBuf = Buffer.from(stateCheck.nonce, "utf8");
    if (
      expectedNonceBuf.length === 0 ||
      expectedNonceBuf.length !== stateNonceBuf.length ||
      !crypto.timingSafeEqual(expectedNonceBuf, stateNonceBuf)
    ) {
      return {
        valid: false,
        error: "Nonce de seguridad OAuth inválido o reutilizado.",
      };
    }

    if (!tx.codeVerifier || tx.codeVerifier.length < 43) {
      return { valid: false, error: "Verificador PKCE inválido." };
    }

    return { valid: true, codeVerifier: tx.codeVerifier };
  } catch {
    return {
      valid: false,
      error: "La cookie de transacción OAuth es inválida o fue manipulada.",
    };
  }
}
