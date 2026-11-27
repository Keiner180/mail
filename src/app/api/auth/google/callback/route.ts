import { NextRequest, NextResponse } from "next/server";
import { getSessionUser, recordAuditEvent } from "@/lib/auth";
import {
  exchangeCodeForTokens,
  fetchGoogleUserProfile,
  verifyGoogleMailboxCapability,
  revokeGoogleToken,
} from "@/lib/gmail/oauth";
import {
  readAndVerifyOAuthTransaction,
  clearOAuthTxCookie,
} from "@/lib/security/oauth-tx";
import { validateRealEmail } from "@/lib/security/email-validator";
import { getClientIp } from "@/lib/security/rate-limiter";
import { ProvisioningEngine } from "@/lib/provisioning/engine";

function redirectWithCleanup(url: string): NextResponse {
  const res = NextResponse.redirect(url);
  clearOAuthTxCookie(res);
  return res;
}

export async function GET(req: NextRequest) {
  const origin =
    req.nextUrl.origin || process.env.NEXTAUTH_URL || "http://localhost:3005";
  const ip = getClientIp(req.headers);
  const userAgent = req.headers.get("user-agent") || undefined;

  try {
    const searchParams = req.nextUrl.searchParams;
    const errorParam = searchParams.get("error");
    if (errorParam) {
      console.error("Google OAuth error parameter:", errorParam);
      return redirectWithCleanup(
        `${origin}/mail?error=${encodeURIComponent("Permiso de Google denegado o cancelado")}`
      );
    }

    const code = searchParams.get("code");
    const state = searchParams.get("state");

    if (!code || !state) {
      return redirectWithCleanup(
        `${origin}/mail?error=${encodeURIComponent("Parámetros de autorización inválidos")}`
      );
    }

    const user = await getSessionUser();
    if (!user) {
      return redirectWithCleanup(
        `${origin}/auth/login?error=${encodeURIComponent("Sesión expirada durante la autorización")}`
      );
    }

    // Verify both HMAC-signed state AND single-use encrypted HttpOnly OAuth transaction cookie (PKCE + nonce)
    const txCheck = readAndVerifyOAuthTransaction(req, user.id, "google", state);
    if (!txCheck.valid) {
      await recordAuditEvent({
        userId: user.id,
        action: "OAUTH_BIND_REJECTED",
        ip,
        userAgent,
        metadata: { provider: "google", reason: txCheck.error },
      });
      return redirectWithCleanup(
        `${origin}/mail?error=${encodeURIComponent(txCheck.error)}`
      );
    }

    // Exchange authorization code with PKCE code_verifier
    const tokens = await exchangeCodeForTokens(code, txCheck.codeVerifier);
    if (!tokens.access_token) {
      return redirectWithCleanup(
        `${origin}/mail?error=${encodeURIComponent("No se pudo obtener el token de acceso de Google")}`
      );
    }

    // Verify user granted Gmail permissions
    const grantedScope = tokens.scope || "";
    const hasGmailScope =
      grantedScope.includes("gmail") || grantedScope.includes("mail.google.com");
    if (!hasGmailScope) {
      await revokeGoogleToken(tokens.access_token);
      return redirectWithCleanup(
        `${origin}/mail?error=${encodeURIComponent(
          "⚠️ No marcaste la casilla de permisos de Gmail en la pantalla de Google. Por favor vuelve a vincular y asegúrate de MARCAR la casilla 'Ver, editar y redactar correos de Gmail' para poder cargar tu bandeja."
        )}`
      );
    }

    // Fetch user profile from Google to get verified account email and avatar
    const googleProfile = await fetchGoogleUserProfile(tokens.access_token);
    const googleEmail = googleProfile.email;

    if (!googleEmail || googleProfile.verified_email === false) {
      await revokeGoogleToken(tokens.access_token);
      return redirectWithCleanup(
        `${origin}/mail?error=${encodeURIComponent(
          "No se pudo verificar una dirección de correo válida en la cuenta de Google."
        )}`
      );
    }

    const emailCheck = await validateRealEmail(googleEmail, {
      blockDisposable: true,
      checkMx: true,
    });
    if (!emailCheck.valid) {
      await revokeGoogleToken(tokens.access_token);
      await recordAuditEvent({
        userId: user.id,
        action: "OAUTH_BIND_REJECTED",
        ip,
        userAgent,
        metadata: {
          provider: "google",
          email: googleEmail,
          reason: emailCheck.error,
        },
      });
      return redirectWithCleanup(
        `${origin}/mail?error=${encodeURIComponent(emailCheck.error || "Correo electrónico inválido")}`
      );
    }

    // Live check that the account actually has an active Gmail mailbox for send/receive
    const mailboxCheck = await verifyGoogleMailboxCapability(
      tokens.access_token,
      emailCheck.email
    );
    if (!mailboxCheck.ok) {
      await revokeGoogleToken(tokens.access_token);
      await recordAuditEvent({
        userId: user.id,
        action: "OAUTH_BIND_REJECTED",
        ip,
        userAgent,
        metadata: {
          provider: "google",
          email: emailCheck.email,
          reason: mailboxCheck.error,
        },
      });
      return redirectWithCleanup(
        `${origin}/mail?error=${encodeURIComponent(
          mailboxCheck.error || "La cuenta de Google no tiene un buzón activo."
        )}`
      );
    }

    await ProvisioningEngine.bindAccount({
      userId: user.id,
      provider: "google",
      email: emailCheck.email,
      name: googleProfile.name || emailCheck.email,
      avatar: googleProfile.picture || null,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token || "",
      scope: tokens.scope || null,
      tokenExpiresAt: tokens.expiry_date ? new Date(tokens.expiry_date) : null,
      verifiedMailbox: true,
    });

    return redirectWithCleanup(
      `${origin}/mail?connected=true&email=${encodeURIComponent(emailCheck.email)}`
    );
  } catch (error: unknown) {
    console.error("OAuth callback processing error:", error);
    const msg =
      error instanceof Error
        ? error.message
        : "Error al vincular cuenta de Google";
    return redirectWithCleanup(`${origin}/mail?error=${encodeURIComponent(msg)}`);
  }
}
