import { google } from "googleapis";
import { ConnectedAccount } from "@prisma/client";
import { db } from "../db";
import {
  buildAccountAad,
  encryptScopedText,
  decryptScopedText,
  parseEncryptedEnvelope,
} from "../crypto";
import { createSignedOAuthState } from "../security/csrf";

const SCOPES = [
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://mail.google.com/",
  "https://www.googleapis.com/auth/calendar",
  "https://www.googleapis.com/auth/calendar.events",
];

export function getOAuth2Client() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const redirectUri =
    process.env.GOOGLE_REDIRECT_URI ||
    "http://localhost:3005/api/auth/google/callback";

  if (!clientId || !clientSecret) {
    throw new Error(
      "Credenciales de Google OAuth no configuradas en variables de entorno."
    );
  }

  return new google.auth.OAuth2(clientId, clientSecret, redirectUri);
}

export function generateAuthUrl(
  userId: string,
  options?: { state?: string; codeChallenge?: string }
): string {
  const oauth2Client = getOAuth2Client();
  const state = options?.state || createSignedOAuthState(userId);

  return oauth2Client.generateAuthUrl({
    access_type: "offline",
    prompt: "select_account consent",
    scope: SCOPES,
    state,
    include_granted_scopes: true,
    ...(options?.codeChallenge
      ? {
          code_challenge: options.codeChallenge,
          code_challenge_method: "S256" as unknown as never,
        }
      : {}),
  });
}

export async function exchangeCodeForTokens(
  code: string,
  codeVerifier?: string
) {
  const oauth2Client = getOAuth2Client();
  if (codeVerifier) {
    const { tokens } = await oauth2Client.getToken({ code, codeVerifier });
    return tokens;
  }
  const { tokens } = await oauth2Client.getToken(code);
  return tokens;
}

export async function fetchGoogleUserProfile(accessToken: string) {
  const oauth2Client = getOAuth2Client();
  oauth2Client.setCredentials({ access_token: accessToken });

  const oauth2 = google.oauth2({ version: "v2", auth: oauth2Client });
  const { data } = await oauth2.userinfo.get();
  return data;
}

/**
 * Verifies in real time that the Google account has a real, active Gmail mailbox
 * capable of sending and receiving messages (prevents phantom/non-mailbox accounts).
 */
export async function verifyGoogleMailboxCapability(
  accessToken: string,
  expectedEmail: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const oauth2Client = getOAuth2Client();
    oauth2Client.setCredentials({ access_token: accessToken });
    const gmail = google.gmail({ version: "v1", auth: oauth2Client });

    const [profileRes, inboxRes] = await Promise.all([
      gmail.users.getProfile({ userId: "me" }),
      gmail.users.labels.get({ userId: "me", id: "INBOX" }),
    ]);

    const mailboxEmail = profileRes.data.emailAddress?.toLowerCase().trim() || "";
    const normalizedExpected = expectedEmail.toLowerCase().trim();

    if (!mailboxEmail || mailboxEmail !== normalizedExpected) {
      return {
        ok: false,
        error:
          "El buzón verificado en Gmail no coincide con el perfil autorizado.",
      };
    }

    if (!inboxRes.data?.id) {
      return {
        ok: false,
        error:
          "Esta cuenta de Google no tiene una bandeja de entrada (INBOX) activa.",
      };
    }

    return { ok: true };
  } catch (err) {
    console.error("[GoogleOAuth] Mailbox verification failed:", err);
    return {
      ok: false,
      error:
        "Esta cuenta de Google no tiene un buzón de Gmail activo o faltan permisos para enviar y recibir correos.",
    };
  }
}

export async function revokeGoogleToken(token: string): Promise<void> {
  if (!token) return;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    await fetch(
      `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        signal: controller.signal,
      }
    );
    clearTimeout(timer);
  } catch {
    // Best-effort revocation; local deletion always proceeds
  }
}

/**
 * Returns an authenticated OAuth2Client, automatically refreshing the access token if needed.
 * Enforces per-account AAD decryption isolation and active account status.
 */
export async function getAuthenticatedClient(account: ConnectedAccount) {
  if (account.status !== "active") {
    throw new Error(
      "Esta cuenta de correo no está activa o fue revocada. Vuelve a vincularla."
    );
  }

  const oauth2Client = getOAuth2Client();
  const aad = buildAccountAad(account.userId, account.provider, account.email);

  const accessToken = decryptScopedText(account.accessTokenEnc, aad);
  const refreshToken = decryptScopedText(account.refreshTokenEnc, aad);

  oauth2Client.setCredentials({
    access_token: accessToken,
    refresh_token: refreshToken,
    expiry_date: account.tokenExpiresAt
      ? account.tokenExpiresAt.getTime()
      : undefined,
  });

  // Check if token is expired or will expire in less than 5 minutes
  const now = Date.now();
  const expiresAt = account.tokenExpiresAt ? account.tokenExpiresAt.getTime() : 0;
  const isExpiringSoon = !expiresAt || expiresAt - now < 5 * 60 * 1000;

  if (isExpiringSoon && refreshToken) {
    try {
      const refreshed = await oauth2Client.refreshAccessToken();
      const newTokens = refreshed.credentials;

      const newAccessTokenEnc = encryptScopedText(
        newTokens.access_token || accessToken,
        aad
      );
      const newRefreshTokenEnc = newTokens.refresh_token
        ? encryptScopedText(newTokens.refresh_token, aad)
        : account.refreshTokenEnc;

      const newExpiry = newTokens.expiry_date
        ? new Date(newTokens.expiry_date)
        : new Date(Date.now() + 3600 * 1000);
      const envelope = parseEncryptedEnvelope(newAccessTokenEnc);

      await db.$transaction([
        db.connectedAccount.update({
          where: { id: account.id },
          data: {
            accessTokenEnc: newAccessTokenEnc,
            refreshTokenEnc: newRefreshTokenEnc,
            tokenExpiresAt: newExpiry,
            status: "active",
            lastSyncAt: new Date(),
          },
        }),
        db.oAuthToken.updateMany({
          where: { accountId: account.id },
          data: {
            accessTokenEnc: newAccessTokenEnc,
            refreshTokenEnc: newRefreshTokenEnc,
            expiresAt: newExpiry,
            encryptionIv: envelope.iv,
            encryptionTag: envelope.authTag,
            keyId: envelope.keyId,
          },
        }),
      ]);

      oauth2Client.setCredentials(newTokens);
    } catch (err: unknown) {
      console.error(`Error renovando token para cuenta ${account.email}:`, err);
      const errorMessage = err instanceof Error ? err.message : String(err);
      if (errorMessage.includes("invalid_grant")) {
        await db.connectedAccount.update({
          where: { id: account.id },
          data: { status: "revoked" },
        });
        throw new Error(
          "El acceso a Gmail fue revocado o expiró. Por favor, vuelve a vincular tu cuenta."
        );
      }
      throw err;
    }
  }

  return oauth2Client;
}
