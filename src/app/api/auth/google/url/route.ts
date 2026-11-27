import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { generateAuthUrl } from "@/lib/gmail/oauth";
import { checkRateLimit, RateLimitPresets } from "@/lib/security/rate-limiter";
import {
  createOAuthTransaction,
  setOAuthTxCookie,
} from "@/lib/security/oauth-tx";

export async function GET() {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const rateLimit = checkRateLimit(
      `oauth_init:${user.id}:google`,
      RateLimitPresets.OAUTH_INIT
    );
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Demasiados intentos de vinculación seguidos. Espera un momento." },
        { status: 429 }
      );
    }

    const tx = createOAuthTransaction(user.id, "google");
    const url = generateAuthUrl(user.id, {
      state: tx.state,
      codeChallenge: tx.codeChallenge,
    });

    const res = NextResponse.json({ url });
    res.headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
    setOAuthTxCookie(res, tx.cookieValue);
    return res;
  } catch (error: unknown) {
    console.error("Error generating OAuth URL:", error);
    const message =
      error instanceof Error
        ? error.message
        : "Error al iniciar autorización con Google";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
