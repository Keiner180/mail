import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  getMessage,
  modifyMessage,
  trashMessage,
  untrashMessage,
  deleteMessage,
} from "@/lib/gmail/service";
import {
  getOutlookMessage,
  modifyOutlookMessage,
  deleteOutlookMessage,
} from "@/lib/outlook/service";
import {
  parseJsonBodySafe,
  isValidResourceId,
} from "@/lib/security/request-guard";
import { checkRateLimit, RateLimitPresets } from "@/lib/security/rate-limiter";

const ALLOWED_MS_ACTIONS = new Set(["markRead", "markUnread", "star", "unstar", "trash"]);

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const { id: messageId } = await params;
    if (!isValidResourceId(messageId, 512)) {
      return NextResponse.json({ error: "ID de mensaje inválido." }, { status: 400 });
    }

    const accountId = req.nextUrl.searchParams.get("accountId");
    if (accountId && !isValidResourceId(accountId)) {
      return NextResponse.json({ error: "ID de cuenta inválido." }, { status: 400 });
    }

    let account;
    if (accountId) {
      account = await db.connectedAccount.findFirst({
        where: { id: accountId, userId: user.id },
      });
    } else {
      account = await db.connectedAccount.findFirst({
        where: { userId: user.id },
        orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
      });
    }

    if (!account) {
      return NextResponse.json({ error: "Cuenta no encontrada" }, { status: 404 });
    }
    if (account.status !== "active") {
      return NextResponse.json(
        { error: "Esta cuenta está revocada o inactiva. Vuelve a vincularla." },
        { status: 403 }
      );
    }

    const isMicrosoft = account.provider === "microsoft" || account.provider === "outlook";
    const message = isMicrosoft
      ? await getOutlookMessage(account, messageId)
      : await getMessage(account, messageId);

    if (message.isUnread) {
      if (isMicrosoft) {
        modifyOutlookMessage(account, messageId, { isRead: true }).catch((err) =>
          console.error("Failed to auto-mark Outlook message as read:", err)
        );
      } else {
        modifyMessage(account, messageId, { removeLabelIds: ["UNREAD"] }).catch((err) =>
          console.error("Failed to auto-mark Gmail message as read:", err)
        );
      }
      message.isUnread = false;
      message.labels = message.labels.filter((l) => l !== "UNREAD");
    }

    return NextResponse.json({ message });
  } catch (error: unknown) {
    console.error("Error retrieving message:", error);
    const msg = error instanceof Error ? error.message : "Error al obtener el correo";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const rateLimit = checkRateLimit(
      `mail_patch:${user.id}`,
      RateLimitPresets.MUTATION_API
    );
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Demasiadas modificaciones seguidas. Espera un momento." },
        { status: 429 }
      );
    }

    const { id: messageId } = await params;
    if (!isValidResourceId(messageId, 512)) {
      return NextResponse.json({ error: "ID de mensaje inválido." }, { status: 400 });
    }

    const parsedBody = await parseJsonBodySafe<{
      accountId?: string;
      action?: string;
    }>(req, 8 * 1024);

    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error },
        { status: parsedBody.status }
      );
    }

    const { accountId, action } = parsedBody.data;
    if (!isValidResourceId(accountId)) {
      return NextResponse.json({ error: "ID de cuenta inválido." }, { status: 400 });
    }
    if (!action || typeof action !== "string") {
      return NextResponse.json({ error: "Acción requerida." }, { status: 400 });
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

    const isMicrosoft = account.provider === "microsoft" || account.provider === "outlook";

    if (isMicrosoft) {
      if (!ALLOWED_MS_ACTIONS.has(action)) {
        return NextResponse.json({ error: "Acción no reconocida" }, { status: 400 });
      }
      switch (action) {
        case "markRead":
          await modifyOutlookMessage(account, messageId, { isRead: true });
          break;
        case "markUnread":
          await modifyOutlookMessage(account, messageId, { isRead: false });
          break;
        case "star":
          await modifyOutlookMessage(account, messageId, { isStarred: true });
          break;
        case "unstar":
          await modifyOutlookMessage(account, messageId, { isStarred: false });
          break;
        case "trash":
          await deleteOutlookMessage(account, messageId);
          break;
      }
    } else {
      switch (action) {
        case "markRead":
          await modifyMessage(account, messageId, { removeLabelIds: ["UNREAD"] });
          break;
        case "markUnread":
          await modifyMessage(account, messageId, { addLabelIds: ["UNREAD"] });
          break;
        case "star":
          await modifyMessage(account, messageId, { addLabelIds: ["STARRED"] });
          break;
        case "unstar":
          await modifyMessage(account, messageId, { removeLabelIds: ["STARRED"] });
          break;
        case "archive":
          await modifyMessage(account, messageId, { removeLabelIds: ["INBOX"] });
          break;
        case "spam":
          await modifyMessage(account, messageId, {
            addLabelIds: ["SPAM"],
            removeLabelIds: ["INBOX"],
          });
          break;
        case "trash":
          await trashMessage(account, messageId);
          break;
        case "untrash":
          await untrashMessage(account, messageId);
          break;
        default:
          return NextResponse.json({ error: "Acción no reconocida" }, { status: 400 });
      }
    }

    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    console.error("Error updating message labels:", error);
    const msg = error instanceof Error ? error.message : "Error al actualizar mensaje";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const { id: messageId } = await params;
    if (!isValidResourceId(messageId, 512)) {
      return NextResponse.json({ error: "ID de mensaje inválido." }, { status: 400 });
    }

    const accountId = req.nextUrl.searchParams.get("accountId");
    if (accountId && !isValidResourceId(accountId)) {
      return NextResponse.json({ error: "ID de cuenta inválido." }, { status: 400 });
    }
    const permanent = req.nextUrl.searchParams.get("permanent") === "true";

    const account = accountId
      ? await db.connectedAccount.findFirst({
          where: { id: accountId, userId: user.id },
        })
      : await db.connectedAccount.findFirst({
          where: { userId: user.id },
          orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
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

    const isMicrosoft = account.provider === "microsoft" || account.provider === "outlook";

    if (isMicrosoft) {
      await deleteOutlookMessage(account, messageId);
    } else {
      if (permanent) {
        await deleteMessage(account, messageId);
      } else {
        await trashMessage(account, messageId);
      }
    }

    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    console.error("Error deleting message:", error);
    const msg = error instanceof Error ? error.message : "Error al eliminar mensaje";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
