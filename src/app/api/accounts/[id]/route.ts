import { NextRequest, NextResponse } from "next/server";
import { getSessionUser, recordAuditEvent } from "@/lib/auth";
import { db } from "@/lib/db";
import { buildAccountAad, decryptScopedText } from "@/lib/crypto";
import { revokeGoogleToken } from "@/lib/gmail/oauth";
import {
  checkRateLimit,
  RateLimitPresets,
  getClientIp,
} from "@/lib/security/rate-limiter";
import { isValidResourceId } from "@/lib/security/request-guard";

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const rateLimit = checkRateLimit(
      `acc_delete:${user.id}`,
      RateLimitPresets.MUTATION_API
    );
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Demasiadas operaciones seguidas. Espera un momento." },
        { status: 429 }
      );
    }

    const { id } = await params;
    if (!isValidResourceId(id)) {
      return NextResponse.json({ error: "ID de cuenta inválido." }, { status: 400 });
    }

    const account = await db.connectedAccount.findFirst({
      where: {
        id,
        userId: user.id,
      },
    });

    if (!account) {
      return NextResponse.json({ error: "Cuenta no encontrada" }, { status: 404 });
    }

    // Best-effort token revocation on the provider side before local deletion
    if (account.provider === "google") {
      try {
        const aad = buildAccountAad(account.userId, account.provider, account.email);
        const tokenToRevoke =
          (account.refreshTokenEnc
            ? decryptScopedText(account.refreshTokenEnc, aad)
            : "") ||
          (account.accessTokenEnc
            ? decryptScopedText(account.accessTokenEnc, aad)
            : "");
        if (tokenToRevoke) {
          await revokeGoogleToken(tokenToRevoke);
        }
      } catch {
        // Proceed with local disconnection even if provider revocation fails
      }
    }

    await db.connectedAccount.delete({
      where: { id },
    });

    if (account.isDefault) {
      const nextAccount = await db.connectedAccount.findFirst({
        where: { userId: user.id },
        orderBy: { createdAt: "asc" },
      });

      if (nextAccount) {
        await db.connectedAccount.update({
          where: { id: nextAccount.id },
          data: { isDefault: true },
        });
      }
    }

    await recordAuditEvent({
      userId: user.id,
      action: "ACCOUNT_DISCONNECTED",
      ip: getClientIp(req.headers),
      userAgent: req.headers.get("user-agent"),
      metadata: {
        accountId: account.id,
        email: account.email,
        provider: account.provider,
      },
    });

    return NextResponse.json({ success: true, message: "Cuenta desvinculada exitosamente" });
  } catch (error) {
    console.error("Error deleting account:", error);
    return NextResponse.json({ error: "Error al desvincular cuenta" }, { status: 500 });
  }
}
