import { NextRequest, NextResponse } from "next/server";
import { getSessionUser, recordAuditEvent } from "@/lib/auth";
import {
  exchangeMicrosoftCode,
  fetchMicrosoftUserProfile,
  verifyMicrosoftMailboxCapability,
} from "@/lib/outlook/oauth";
import {
  readAndVerifyOAuthTransaction,
  clearOAuthTxCookie,
} from "@/lib/security/oauth-tx";
import { validateRealEmail } from "@/lib/security/email-validator";
import { getClientIp } from "@/lib/security/rate-limiter";
import { ProvisioningEngine } from "@/lib/provisioning/engine";

function redirectWithCleanup(url: URL): NextResponse {
  const res = NextResponse.redirect(url);
  clearOAuthTxCookie(res);
  return res;
}

export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl;
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const error = searchParams.get("error");
  const errorDescription = searchParams.get("error_description");

  const baseUrl = req.nextUrl.origin;
  const ip = getClientIp(req.headers);
  const userAgent = req.headers.get("user-agent") || undefined;

  if (error || !code) {
    const errorMsg =
      errorDescription ||
      error ||
      "Autorización cancelada o denegada por Microsoft";
    return redirectWithCleanup(
      new URL(`/mail?error=${encodeURIComponent(errorMsg)}`, baseUrl)
    );
  }

  if (!state) {
    return redirectWithCleanup(
      new URL("/mail?error=Solicitud+inválida+sin+parámetro+state", baseUrl)
    );
  }

  const user = await getSessionUser();
  if (!user) {
    return redirectWithCleanup(
      new URL(
        "/auth/login?error=Sesión+expirada+durante+la+autorización",
        baseUrl
      )
    );
  }

  // Verify both HMAC-signed state AND single-use encrypted HttpOnly OAuth transaction cookie (PKCE + nonce)
  const txCheck = readAndVerifyOAuthTransaction(req, user.id, "microsoft", state);
  if (!txCheck.valid) {
    await recordAuditEvent({
      userId: user.id,
      action: "OAUTH_BIND_REJECTED",
      ip,
      userAgent,
      metadata: { provider: "microsoft", reason: txCheck.error },
    });
    return redirectWithCleanup(
      new URL(`/mail?error=${encodeURIComponent(txCheck.error)}`, baseUrl)
    );
  }

  try {
    // Exchange code for Microsoft tokens with PKCE code_verifier
    const tokens = await exchangeMicrosoftCode(code, txCheck.codeVerifier);
    const profile = await fetchMicrosoftUserProfile(tokens.accessToken);

    if (!profile.email) {
      return redirectWithCleanup(
        new URL(
          "/mail?error=No+se+pudo+obtener+el+correo+de+la+cuenta+Microsoft",
          baseUrl
        )
      );
    }

    const emailCheck = await validateRealEmail(profile.email, {
      blockDisposable: true,
      checkMx: true,
    });
    if (!emailCheck.valid) {
      await recordAuditEvent({
        userId: user.id,
        action: "OAUTH_BIND_REJECTED",
        ip,
        userAgent,
        metadata: {
          provider: "microsoft",
          email: profile.email,
          reason: emailCheck.error,
        },
      });
      return redirectWithCleanup(
        new URL(
          `/mail?error=${encodeURIComponent(emailCheck.error || "Correo inválido")}`,
          baseUrl
        )
      );
    }

    // Live check that the Microsoft account actually has an active Outlook mailbox for send/receive
    const mailboxCheck = await verifyMicrosoftMailboxCapability(
      tokens.accessToken,
      tokens.scope || ""
    );
    if (!mailboxCheck.ok) {
      await recordAuditEvent({
        userId: user.id,
        action: "OAUTH_BIND_REJECTED",
        ip,
        userAgent,
        metadata: {
          provider: "microsoft",
          email: emailCheck.email,
          reason: mailboxCheck.error,
        },
      });
      return redirectWithCleanup(
        new URL(
          `/mail?error=${encodeURIComponent(
            mailboxCheck.error || "La cuenta Microsoft no tiene un buzón activo."
          )}`,
          baseUrl
        )
      );
    }

    const expiresAt = new Date(Date.now() + tokens.expiresIn * 1000);

    await ProvisioningEngine.bindAccount({
      userId: user.id,
      provider: "microsoft",
      email: emailCheck.email,
      name: profile.name || emailCheck.email,
      avatar: null,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      scope: tokens.scope || null,
      tokenExpiresAt: expiresAt,
      verifiedMailbox: true,
    });

    return redirectWithCleanup(
      new URL(
        `/mail?connected=true&email=${encodeURIComponent(emailCheck.email)}&provider=outlook`,
        baseUrl
      )
    );
  } catch (err: any) {
    console.error("Microsoft OAuth callback error:", err);
    return redirectWithCleanup(
      new URL(
        `/mail?error=${encodeURIComponent(err.message || "Error al vincular cuenta de Microsoft")}`,
        baseUrl
      )
    );
  }
}
