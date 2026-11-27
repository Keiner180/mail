import { NextRequest, NextResponse } from "next/server";
import { getSessionUser, recordAuditEvent } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  checkRateLimit,
  RateLimitPresets,
  getClientIp,
} from "@/lib/security/rate-limiter";
import { isValidResourceId } from "@/lib/security/request-guard";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const rateLimit = checkRateLimit(
      `acc_default:${user.id}`,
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

    await db.$transaction([
      db.connectedAccount.updateMany({
        where: { userId: user.id },
        data: { isDefault: false },
      }),
      db.connectedAccount.update({
        where: { id },
        data: { isDefault: true },
      }),
    ]);

    await recordAuditEvent({
      userId: user.id,
      action: "DEFAULT_ACCOUNT_CHANGED",
      ip: getClientIp(req.headers),
      userAgent: req.headers.get("user-agent"),
      metadata: { accountId: account.id, email: account.email },
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Error setting default account:", error);
    return NextResponse.json({ error: "Error al actualizar cuenta predeterminada" }, { status: 500 });
  }
}
