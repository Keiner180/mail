import { ConnectedAccount } from "@prisma/client";
import { db } from "../db";
import {
  buildAccountAad,
  encryptScopedText,
  decryptScopedText,
  parseEncryptedEnvelope,
} from "../crypto";
import { createSignedOAuthState } from "../security/csrf";

const MS_AUTH_ENDPOINT =
  "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
const MS_TOKEN_ENDPOINT =
  "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const MS_GRAPH_ME = "https://graph.microsoft.com/v1.0/me";

const MS_SCOPES = [
  "openid",
  "profile",
  "email",
  "offline_access",
  "Mail.ReadWrite",
  "Mail.Send",
  "User.Read",
];

export function getMicrosoftCredentials() {
  const clientId = process.env.MICROSOFT_CLIENT_ID;
  const clientSecret = process.env.MICROSOFT_CLIENT_SECRET;
  const redirectUri =
    process.env.MICROSOFT_REDIRECT_URI ||
    "http://localhost:3005/api/auth/microsoft/callback";

  return {
    clientId,
    clientSecret,
    redirectUri,
    isConfigured: Boolean(clientId && clientSecret),
  };
}

export function generateMicrosoftAuthUrl(
  userId: string,
  options?: { state?: string; codeChallenge?: string }
): { url: string; state: string } {
  const { clientId, redirectUri, isConfigured } = getMicrosoftCredentials();

  if (!isConfigured || !clientId) {
    throw new Error(
      "Credenciales de Microsoft OAuth 2.0 (MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET) no configuradas en .env."
    );
  }

  const state = options?.state || createSignedOAuthState(userId);

  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    response_mode: "query",
    scope: MS_SCOPES.join(" "),
    state,
    prompt: "consent",
  });

  if (options?.codeChallenge) {
    params.set("code_challenge", options.codeChallenge);
    params.set("code_challenge_method", "S256");
  }

  return {
    url: `${MS_AUTH_ENDPOINT}?${params.toString()}`,
    state,
  };
}

export async function exchangeMicrosoftCode(
  code: string,
  codeVerifier?: string
) {
  const { clientId, clientSecret, redirectUri } = getMicrosoftCredentials();

  if (!clientId || !clientSecret) {
    throw new Error("Credenciales de Microsoft OAuth no configuradas.");
  }

  const params = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });

  if (codeVerifier) {
    params.set("code_verifier", codeVerifier);
  }

  const res = await fetch(MS_TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(
      data.error_description ||
        data.error ||
        "Error al obtener tokens de Microsoft"
    );
  }

  return {
    accessToken: data.access_token as string,
    refreshToken: data.refresh_token as string,
    expiresIn: data.expires_in as number,
    scope: data.scope as string,
  };
}

/**
 * Verifies in real time that the Microsoft account has a real, active Outlook/Exchange
 * mailbox with Mail.ReadWrite and Mail.Send permissions before binding.
 */
export async function verifyMicrosoftMailboxCapability(
  accessToken: string,
  grantedScope: string
): Promise<{ ok: boolean; error?: string }> {
  const scopeLower = (grantedScope || "").toLowerCase();
  if (
    !scopeLower.includes("mail.readwrite") ||
    !scopeLower.includes("mail.send")
  ) {
    return {
      ok: false,
      error:
        "No se otorgaron los permisos requeridos de lectura y envío de correo en Microsoft.",
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    const [inboxRes, sentRes] = await Promise.all([
      fetch(`${MS_GRAPH_ME}/mailFolders/inbox?$select=id`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: controller.signal,
      }),
      fetch(`${MS_GRAPH_ME}/mailFolders/sentitems?$select=id`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: controller.signal,
      }),
    ]);

    if (!inboxRes.ok || !sentRes.ok) {
      return {
        ok: false,
        error:
          "Esta cuenta de Microsoft no tiene un buzón activo de Outlook/Exchange para enviar o recibir correos.",
      };
    }

    return { ok: true };
  } catch (err) {
    console.error("[MicrosoftOAuth] Mailbox verification failed:", err);
    return {
      ok: false,
      error:
        "No se pudo verificar un buzón activo en esta cuenta de Microsoft.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function refreshMicrosoftToken(
  account: ConnectedAccount
): Promise<string> {
  if (account.status !== "active") {
    throw new Error(
      "Esta cuenta de Microsoft no está activa o fue revocada. Vuelve a vincularla."
    );
  }

  const { clientId, clientSecret, redirectUri } = getMicrosoftCredentials();
  if (!clientId || !clientSecret) {
    throw new Error("Credenciales de Microsoft OAuth no configuradas.");
  }

  const aad = buildAccountAad(account.userId, account.provider, account.email);
  const refreshToken = decryptScopedText(account.refreshTokenEnc, aad);

  const params = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    redirect_uri: redirectUri,
    grant_type: "refresh_token",
  });

  const res = await fetch(MS_TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });

  const data = await res.json();
  if (!res.ok) {
    if (data.error === "invalid_grant") {
      await db.connectedAccount.update({
        where: { id: account.id },
        data: { status: "revoked" },
      });
      throw new Error("El acceso a la cuenta de Microsoft fue revocado.");
    }
    throw new Error(
      data.error_description || "Error al renovar token de Microsoft"
    );
  }

  const newAccessToken = data.access_token as string;
  const newRefreshToken = (data.refresh_token as string) || refreshToken;
  const expiresIn = data.expires_in as number;
  const expiresAt = new Date(Date.now() + expiresIn * 1000);

  const encAccessToken = encryptScopedText(newAccessToken, aad);
  const encRefreshToken = encryptScopedText(newRefreshToken, aad);
  const envelope = parseEncryptedEnvelope(encAccessToken);

  await db.$transaction([
    db.connectedAccount.update({
      where: { id: account.id },
      data: {
        accessTokenEnc: encAccessToken,
        refreshTokenEnc: encRefreshToken,
        tokenExpiresAt: expiresAt,
        status: "active",
        updatedAt: new Date(),
      },
    }),
    db.oAuthToken.updateMany({
      where: { accountId: account.id },
      data: {
        accessTokenEnc: encAccessToken,
        refreshTokenEnc: encRefreshToken,
        expiresAt,
        encryptionIv: envelope.iv,
        encryptionTag: envelope.authTag,
        keyId: envelope.keyId,
      },
    }),
  ]);

  return newAccessToken;
}

export async function getValidMicrosoftAccessToken(
  account: ConnectedAccount
): Promise<string> {
  if (account.status !== "active") {
    throw new Error(
      "Esta cuenta de Microsoft no está activa o fue revocada. Vuelve a vincularla."
    );
  }

  const isExpired =
    !account.tokenExpiresAt ||
    new Date(account.tokenExpiresAt).getTime() - Date.now() < 300000;

  if (isExpired) {
    return refreshMicrosoftToken(account);
  }

  const aad = buildAccountAad(account.userId, account.provider, account.email);
  return decryptScopedText(account.accessTokenEnc, aad);
}

export async function fetchMicrosoftUserProfile(accessToken: string) {
  const res = await fetch(MS_GRAPH_ME, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!res.ok) {
    throw new Error("Error al consultar el perfil de Microsoft Graph");
  }

  const data = await res.json();
  const email = data.mail || data.userPrincipalName || "";
  const name = data.displayName || email.split("@")[0] || "Usuario Outlook";

  return {
    email,
    name,
    id: data.id,
  };
}
