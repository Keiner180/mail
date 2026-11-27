import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { saveDraft, OutgoingEmailPayload } from "@/lib/gmail/service";
import {
  sanitizeEmailList,
  sanitizeEmailHeader,
  validateAndSanitizeAttachment,
} from "@/lib/security/sanitizer";
import { checkRateLimit, RateLimitPresets } from "@/lib/security/rate-limiter";
import {
  parseJsonBodySafe,
  isValidResourceId,
} from "@/lib/security/request-guard";

const MAX_DRAFT_BODY_BYTES = 36 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENTS_BYTES = 25 * 1024 * 1024;
const MAX_SUBJECT_CHARS = 998;
const MAX_HTML_BODY_CHARS = 5 * 1024 * 1024;

export async function POST(req: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const rateLimit = checkRateLimit(
      `mail_draft:${user.id}`,
      RateLimitPresets.MUTATION_API
    );
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Demasiadas operaciones de borrador. Espera un momento." },
        { status: 429 }
      );
    }

    const parsedBody = await parseJsonBodySafe<{
      accountId?: string;
      draftId?: string;
      to?: string | string[];
      cc?: string | string[];
      bcc?: string | string[];
      subject?: string;
      bodyHtml?: string;
      bodyText?: string;
      attachments?: Array<{
        filename?: string;
        mimeType?: string;
        contentBase64?: string;
      }>;
      threadId?: string;
    }>(req, MAX_DRAFT_BODY_BYTES);

    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error },
        { status: parsedBody.status }
      );
    }

    const {
      accountId,
      draftId,
      to = [],
      cc = [],
      bcc = [],
      subject = "",
      bodyHtml = "",
      bodyText,
      attachments = [],
      threadId,
    } = parsedBody.data;

    if (!isValidResourceId(accountId)) {
      return NextResponse.json({ error: "Cuenta inválida." }, { status: 400 });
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

    const safeSubject =
      sanitizeEmailHeader(typeof subject === "string" ? subject : "").slice(0, MAX_SUBJECT_CHARS) ||
      "(Borrador sin asunto)";
    const safeHtml = typeof bodyHtml === "string" ? bodyHtml : "<p></p>";
    if (safeHtml.length > MAX_HTML_BODY_CHARS) {
      return NextResponse.json(
        { error: "El cuerpo del borrador supera el tamaño máximo permitido (5 MB)." },
        { status: 400 }
      );
    }

    const sanitizedAttachments: {
      filename: string;
      mimeType: string;
      contentBase64: string;
    }[] = [];
    let totalBytes = 0;

    if (attachments && Array.isArray(attachments)) {
      if (attachments.length > 20) {
        return NextResponse.json(
          { error: "Máximo 20 archivos adjuntos por borrador." },
          { status: 400 }
        );
      }

      for (const att of attachments) {
        if (
          !att ||
          typeof att.filename !== "string" ||
          typeof att.contentBase64 !== "string"
        ) {
          return NextResponse.json(
            { error: "Adjunto con formato inválido." },
            { status: 400 }
          );
        }

        const approxSize = Math.round((att.contentBase64.length * 3) / 4);
        totalBytes += approxSize;
        if (totalBytes > MAX_TOTAL_ATTACHMENTS_BYTES) {
          return NextResponse.json(
            { error: "Los adjuntos superan el tamaño máximo total de 25 MB." },
            { status: 400 }
          );
        }

        const check = validateAndSanitizeAttachment(att.filename, approxSize);
        if (!check.valid) {
          return NextResponse.json({ error: check.error }, { status: 400 });
        }

        sanitizedAttachments.push({
          filename: check.sanitizedFilename,
          mimeType:
            typeof att.mimeType === "string"
              ? sanitizeEmailHeader(att.mimeType) || "application/octet-stream"
              : "application/octet-stream",
          contentBase64: att.contentBase64,
        });
      }
    }

    const payload: OutgoingEmailPayload & { draftId?: string } = {
      draftId: typeof draftId === "string" && isValidResourceId(draftId, 256) ? draftId : undefined,
      to: sanitizeEmailList(Array.isArray(to) ? to : to ? [to] : []),
      cc: cc ? sanitizeEmailList(Array.isArray(cc) ? cc : [cc]) : undefined,
      bcc: bcc ? sanitizeEmailList(Array.isArray(bcc) ? bcc : [bcc]) : undefined,
      subject: safeSubject,
      bodyHtml: safeHtml,
      bodyText: typeof bodyText === "string" ? bodyText.slice(0, MAX_HTML_BODY_CHARS) : undefined,
      attachments: sanitizedAttachments.length > 0 ? sanitizedAttachments : undefined,
      threadId:
        typeof threadId === "string" && isValidResourceId(threadId, 256)
          ? threadId
          : undefined,
    };

    const res = await saveDraft(account, payload);

    return NextResponse.json({
      success: true,
      draftId: res.id,
      messageId: res.message?.id,
    });
  } catch (error: unknown) {
    console.error("Error saving draft:", error);
    const msg = error instanceof Error ? error.message : "Error al guardar el borrador";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
