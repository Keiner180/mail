import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { batchModifyMessages } from "@/lib/gmail/service";
import { checkRateLimit, RateLimitPresets } from "@/lib/security/rate-limiter";
import {
  parseJsonBodySafe,
  isValidResourceId,
} from "@/lib/security/request-guard";

export async function POST(req: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const rateLimit = checkRateLimit(
      `mail_batch:${user.id}`,
      RateLimitPresets.MUTATION_API
    );
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Demasiadas operaciones por lotes. Espera un momento." },
        { status: 429 }
      );
    }

    const parsedBody = await parseJsonBodySafe<{
      accountId?: string;
      messageIds?: string[];
      action?: string;
    }>(req, 32 * 1024);

    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error },
        { status: parsedBody.status }
      );
    }

    const { accountId, messageIds, action } = parsedBody.data;

    if (!isValidResourceId(accountId)) {
      return NextResponse.json({ error: "Cuenta inválida." }, { status: 400 });
    }

    if (!messageIds || !Array.isArray(messageIds) || messageIds.length === 0) {
      return NextResponse.json({ error: "No se seleccionaron mensajes" }, { status: 400 });
    }

    if (messageIds.length > 100) {
      return NextResponse.json(
        { error: "No puedes modificar más de 100 mensajes a la vez." },
        { status: 400 }
      );
    }

    for (const id of messageIds) {
      if (!isValidResourceId(id, 512)) {
        return NextResponse.json(
          { error: "Uno o más identificadores de mensaje son inválidos." },
          { status: 400 }
        );
      }
    }

    const account = await db.connectedAccount.findFirst({
      where: { id: accountId, userId: user.id },
    });

    if (!account) {
      return NextResponse.json({ error: "Cuenta no encontrada" }, { status: 404 });
    }
    if (account.status !== "active") {
      return NextResponse.json(
        { error: "Esta cuenta está revocada o inactiva. Vuelve a vincularla." },
        { status: 403 }
      );
    }

    let addLabelIds: string[] = [];
    let removeLabelIds: string[] = [];

    switch (action) {
      case "markRead":
        removeLabelIds = ["UNREAD"];
        break;
      case "markUnread":
        addLabelIds = ["UNREAD"];
        break;
      case "star":
        addLabelIds = ["STARRED"];
        break;
      case "unstar":
        removeLabelIds = ["STARRED"];
        break;
      case "archive":
        removeLabelIds = ["INBOX"];
        break;
      case "spam":
        addLabelIds = ["SPAM"];
        removeLabelIds = ["INBOX"];
        break;
      case "trash":
        addLabelIds = ["TRASH"];
        removeLabelIds = ["INBOX"];
        break;
      default:
        return NextResponse.json({ error: "Acción por lotes inválida" }, { status: 400 });
    }

    await batchModifyMessages(account, messageIds, { addLabelIds, removeLabelIds });

    return NextResponse.json({ success: true, count: messageIds.length });
  } catch (error: unknown) {
    console.error("Batch modify error:", error);
    const msg = error instanceof Error ? error.message : "Error en operación por lotes";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
