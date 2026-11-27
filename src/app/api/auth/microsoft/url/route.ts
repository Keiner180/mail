import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import {
  generateMicrosoftAuthUrl,
  getMicrosoftCredentials,
} from "@/lib/outlook/oauth";
import { checkRateLimit, RateLimitPresets } from "@/lib/security/rate-limiter";
import {
  createOAuthTransaction,
  setOAuthTxCookie,
} from "@/lib/security/oauth-tx";

export async function GET(_req: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const rateLimit = checkRateLimit(
      `oauth_init:${user.id}:microsoft`,
      RateLimitPresets.OAUTH_INIT
    );
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Demasiados intentos de vinculación seguidos. Espera un momento." },
        { status: 429 }
      );
    }

    const { isConfigured } = getMicrosoftCredentials();

    if (!isConfigured) {
      return NextResponse.json({
        configured: false,
        error:
          "Microsoft OAuth 2.0 no está configurado en las variables de entorno (MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET).",
      });
    }

    const tx = createOAuthTransaction(user.id, "microsoft");
    const { url } = generateMicrosoftAuthUrl(user.id, {
      state: tx.state,
      codeChallenge: tx.codeChallenge,
    });

    const res = NextResponse.json({ configured: true, url });
    res.headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
    setOAuthTxCookie(res, tx.cookieValue);
    return res;
  } catch (error: any) {
    console.error("Microsoft auth URL error:", error);
    return NextResponse.json(
      { error: error.message || "Error al iniciar conexión con Microsoft" },
      { status: 500 }
    );
  }
}
