import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { listMessages } from "@/lib/gmail/service";
import { listOutlookMessages } from "@/lib/outlook/service";
import {
  isValidResourceId,
  sanitizePlainText,
} from "@/lib/security/request-guard";

const ALLOWED_FOLDERS = new Set([
  "INBOX",
  "STARRED",
  "SENT",
  "DRAFT",
  "DRAFTS",
  "SPAM",
  "TRASH",
  "SNOOZED",
  "ALL",
]);

export async function GET(req: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const searchParams = req.nextUrl.searchParams;
    const accountId = searchParams.get("accountId");
    const rawFolder = (searchParams.get("folder") || "INBOX").toUpperCase();
    const folder = ALLOWED_FOLDERS.has(rawFolder) ? rawFolder : "INBOX";
    const q = sanitizePlainText(searchParams.get("q"), 300);
    const pageToken = searchParams.get("pageToken") || undefined;

    const parsedMax = parseInt(searchParams.get("maxResults") || "25", 10);
    const maxResults = Number.isFinite(parsedMax)
      ? Math.min(Math.max(parsedMax, 1), 50)
      : 25;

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
      return NextResponse.json(
        { error: "No hay ninguna cuenta de correo conectada", noAccount: true },
        { status: 404 }
      );
    }

    if (account.status !== "active") {
      return NextResponse.json(
        {
          error: "El acceso a esta cuenta fue revocado o está inactivo. Por favor, vuelve a vincularla.",
          accountRevoked: true,
          account: {
            id: account.id,
            email: account.email,
            name: account.name,
            provider: account.provider,
            status: account.status,
          },
        },
        { status: 403 }
      );
    }

    const isMicrosoft = account.provider === "microsoft" || account.provider === "outlook";
    const result = isMicrosoft
      ? await listOutlookMessages(account, {
          folder,
          q,
          pageToken,
          maxResults,
        })
      : await listMessages(account, {
          folder,
          q,
          pageToken,
          maxResults,
        });

    return NextResponse.json({
      ...result,
      account: {
        id: account.id,
        email: account.email,
        name: account.name,
        avatar: account.avatar,
        provider: account.provider,
      },
    });
  } catch (error: unknown) {
    console.error("Error listing messages:", error);
    const msg = error instanceof Error ? error.message : "Error al obtener mensajes";
    const isPermissionError = msg.includes("Insufficient Permission") || msg.includes("403");

    return NextResponse.json(
      {
        error: isPermissionError
          ? "Permisos insuficientes: Al vincular tu cuenta con Google, no marcaste la casilla que autoriza el acceso a Gmail. Por favor reconecta y marca la casilla correspondiente."
          : msg,
        insufficientPermissions: isPermissionError,
      },
      { status: isPermissionError ? 403 : 500 }
    );
  }
}
