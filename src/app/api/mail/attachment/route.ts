import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { getAttachmentBuffer } from "@/lib/gmail/service";
import { isValidResourceId } from "@/lib/security/request-guard";
import { sanitizeEmailHeader } from "@/lib/security/sanitizer";

const SAFE_MIME_REGEX = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;
const DANGEROUS_MIME_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "text/javascript",
  "application/javascript",
  "application/ecmascript",
  "text/xml",
  "application/xml",
]);

function sanitizeDownloadFilename(raw: string): string {
  const cleaned = sanitizeEmailHeader(raw)
    .replace(/^.*[\\\/]/, "")
    .replace(/\.\./g, "")
    .replace(/["'<>|:*?]/g, "_")
    .trim()
    .slice(0, 180);
  return cleaned || "archivo_adjunto";
}

function getSafeDownloadMimeType(raw: string): string {
  const cleaned = sanitizeEmailHeader(raw).split(";")[0]?.trim().toLowerCase() || "";
  if (!cleaned || !SAFE_MIME_REGEX.test(cleaned) || DANGEROUS_MIME_TYPES.has(cleaned)) {
    return "application/octet-stream";
  }
  return cleaned;
}

export async function GET(req: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const searchParams = req.nextUrl.searchParams;
    const accountId = searchParams.get("accountId");
    const messageId = searchParams.get("messageId");
    const attachmentId = searchParams.get("attachmentId");
    const safeFilename = sanitizeDownloadFilename(
      searchParams.get("filename") || "archivo_adjunto"
    );
    const safeMimeType = getSafeDownloadMimeType(
      searchParams.get("mimeType") || "application/octet-stream"
    );

    if (!accountId || !messageId || !attachmentId) {
      return NextResponse.json({ error: "Parámetros incompletos" }, { status: 400 });
    }

    if (
      !isValidResourceId(accountId) ||
      !isValidResourceId(messageId, 512) ||
      !isValidResourceId(attachmentId, 1024)
    ) {
      return NextResponse.json({ error: "Parámetros inválidos" }, { status: 400 });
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

    const { buffer } = await getAttachmentBuffer(account, messageId, attachmentId);
    const encodedFilename = encodeURIComponent(safeFilename);

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": safeMimeType,
        "Content-Disposition": `attachment; filename="${safeFilename}"; filename*=UTF-8''${encodedFilename}`,
        "Content-Length": buffer.length.toString(),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store, private",
      },
    });
  } catch (error: unknown) {
    console.error("Error downloading attachment:", error);
    const msg = error instanceof Error ? error.message : "Error al descargar el archivo adjunto";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
