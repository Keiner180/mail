import { NextRequest, NextResponse } from "next/server";
import { getSessionUser, recordAuditEvent } from "@/lib/auth";
import { db } from "@/lib/db";
import { sendMessage, OutgoingEmailPayload } from "@/lib/gmail/service";
import { sendOutlookMail } from "@/lib/outlook/service";
import {
  checkRateLimit,
  RateLimitPresets,
  getClientIp,
} from "@/lib/security/rate-limiter";
import { ProvisioningEngine } from "@/lib/provisioning/engine";
import {
  sanitizeEmailHeader,
  validateAndSanitizeAttachment,
} from "@/lib/security/sanitizer";
import {
  parseJsonBodySafe,
  isValidResourceId,
} from "@/lib/security/request-guard";
import { validateRealEmailList } from "@/lib/security/email-validator";

const MAX_SEND_BODY_BYTES = 36 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENTS_BYTES = 25 * 1024 * 1024;
const MAX_SUBJECT_CHARS = 998;
const MAX_HTML_BODY_CHARS = 5 * 1024 * 1024;

export async function POST(req: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const rateLimit = checkRateLimit(`mail_send:${user.id}`, RateLimitPresets.MAIL_SEND);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Límite de envíos excedido. Espera un momento antes de enviar otro correo." },
        { status: 429 }
      );
    }

    await ProvisioningEngine.assertQuota(user.id, "SEND_EMAIL");

    const parsedBody = await parseJsonBodySafe<{
      accountId?: string;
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
      inReplyTo?: string;
      references?: string;
    }>(req, MAX_SEND_BODY_BYTES);

    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error },
        { status: parsedBody.status }
      );
    }

    const {
      accountId,
      to,
      cc,
      bcc,
      subject,
      bodyHtml,
      bodyText,
      attachments,
      threadId,
      inReplyTo,
      references,
    } = parsedBody.data;

    if (!isValidResourceId(accountId)) {
      return NextResponse.json({ error: "Cuenta inválida." }, { status: 400 });
    }

    const rawTo = Array.isArray(to) ? to : typeof to === "string" ? [to] : [];
    const rawCc = Array.isArray(cc) ? cc : typeof cc === "string" && cc ? [cc] : [];
    const rawBcc = Array.isArray(bcc) ? bcc : typeof bcc === "string" && bcc ? [bcc] : [];

    if (rawTo.length === 0) {
      return NextResponse.json(
        { error: "Debes especificar al menos un destinatario válido." },
        { status: 400 }
      );
    }

    const emptyEmailResult: Awaited<ReturnType<typeof validateRealEmailList>> = {
      valid: true,
      emails: [],
    };

    const [toCheck, ccCheck, bccCheck] = await Promise.all([
      validateRealEmailList(rawTo, { checkMx: true, blockDisposable: true }),
      rawCc.length > 0
        ? validateRealEmailList(rawCc, { checkMx: true, blockDisposable: true })
        : Promise.resolve(emptyEmailResult),
      rawBcc.length > 0
        ? validateRealEmailList(rawBcc, { checkMx: true, blockDisposable: true })
        : Promise.resolve(emptyEmailResult),
    ]);

    if (!toCheck.valid || toCheck.emails.length === 0) {
      return NextResponse.json(
        {
          error:
            toCheck.error ||
            `Destinatario inválido${toCheck.invalidEmail ? `: ${toCheck.invalidEmail}` : ""}`,
        },
        { status: 400 }
      );
    }
    if (!ccCheck.valid) {
      return NextResponse.json(
        { error: ccCheck.error || `Destinatario CC inválido: ${ccCheck.invalidEmail}` },
        { status: 400 }
      );
    }
    if (!bccCheck.valid) {
      return NextResponse.json(
        { error: bccCheck.error || `Destinatario BCC inválido: ${bccCheck.invalidEmail}` },
        { status: 400 }
      );
    }

    if (toCheck.emails.length + ccCheck.emails.length + bccCheck.emails.length > 100) {
      return NextResponse.json(
        { error: "No puedes enviar a más de 100 destinatarios por mensaje." },
        { status: 400 }
      );
    }

    const sanitizedSubject =
      sanitizeEmailHeader(typeof subject === "string" ? subject : "").slice(0, MAX_SUBJECT_CHARS) ||
      "(Sin asunto)";

    const safeBodyHtml = typeof bodyHtml === "string" ? bodyHtml : "<p></p>";
    if (safeBodyHtml.length > MAX_HTML_BODY_CHARS) {
      return NextResponse.json(
        { error: "El cuerpo del correo supera el tamaño máximo permitido (5 MB)." },
        { status: 400 }
      );
    }

    const account = await db.connectedAccount.findFirst({
      where: { id: accountId, userId: user.id },
    });

    if (!account) {
      return NextResponse.json({ error: "Cuenta no encontrada" }, { status: 404 });
    }
    if (account.status !== "active") {
      return NextResponse.json(
        { error: "Esta cuenta está revocada o inactiva. Vuelve a vincularla para enviar correos." },
        { status: 403 }
      );
    }

    const sanitizedAttachments: { filename: string; mimeType: string; contentBase64: string }[] = [];
    let totalAttachmentBytes = 0;

    if (attachments !== undefined) {
      if (!Array.isArray(attachments) || attachments.length > 20) {
        return NextResponse.json(
          { error: "Máximo 20 archivos adjuntos permitidos por correo." },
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
            { error: "Uno de los archivos adjuntos tiene un formato inválido." },
            { status: 400 }
          );
        }

        const approxSize = Math.round((att.contentBase64.length * 3) / 4);
        totalAttachmentBytes += approxSize;
        if (totalAttachmentBytes > MAX_TOTAL_ATTACHMENTS_BYTES) {
          return NextResponse.json(
            { error: "El tamaño total de los adjuntos supera los 25 MB permitidos." },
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

    const payload: OutgoingEmailPayload = {
      to: toCheck.emails,
      cc: ccCheck.emails.length > 0 ? ccCheck.emails : undefined,
      bcc: bccCheck.emails.length > 0 ? bccCheck.emails : undefined,
      subject: sanitizedSubject,
      bodyHtml: safeBodyHtml,
      bodyText: typeof bodyText === "string" ? bodyText.slice(0, MAX_HTML_BODY_CHARS) : undefined,
      attachments: sanitizedAttachments.length > 0 ? sanitizedAttachments : undefined,
      threadId: typeof threadId === "string" && isValidResourceId(threadId, 256) ? threadId : undefined,
      inReplyTo: typeof inReplyTo === "string" ? sanitizeEmailHeader(inReplyTo).slice(0, 500) : undefined,
      references: typeof references === "string" ? sanitizeEmailHeader(references).slice(0, 2000) : undefined,
    };

    const isMicrosoft = account.provider === "microsoft" || account.provider === "outlook";
    let messageId: string | undefined;
    let threadIdRes: string | undefined;

    if (isMicrosoft) {
      const res = await sendOutlookMail(account, {
        to: toCheck.emails,
        cc: ccCheck.emails.length > 0 ? ccCheck.emails : undefined,
        bcc: bccCheck.emails.length > 0 ? bccCheck.emails : undefined,
        subject: sanitizedSubject,
        bodyHtml: safeBodyHtml,
        attachments: sanitizedAttachments.map((a) => ({
          filename: a.filename,
          mimeType: a.mimeType,
          contentBase64: a.contentBase64,
          size: Math.round((a.contentBase64.length * 3) / 4),
        })),
      });
      messageId = res.id;
    } else {
      const res = await sendMessage(account, payload);
      messageId = res.id || undefined;
      threadIdRes = res.threadId || undefined;
    }

    await ProvisioningEngine.recordUsage(account.id, "EMAIL_SEND", 1);
    await recordAuditEvent({
      userId: user.id,
      action: "EMAIL_DISPATCHED",
      ip: getClientIp(req.headers),
      userAgent: req.headers.get("user-agent"),
      metadata: {
        accountId: account.id,
        provider: account.provider,
        recipientCount: toCheck.emails.length + ccCheck.emails.length + bccCheck.emails.length,
      },
    });

    return NextResponse.json({
      success: true,
      messageId,
      threadId: threadIdRes,
    });
  } catch (error: unknown) {
    console.error("Error sending message:", error);
    let msg = error instanceof Error ? error.message : "Error al enviar el correo";
    if (msg.includes("Invalid To header")) {
      msg =
        "Una o más direcciones de correo de los destinatarios no son válidas o fueron rechazadas por Google.";
    } else if (msg.includes("invalid_grant")) {
      msg = "La autorización de la cuenta expiró. Por favor ve a Ajustes y reconecta tu cuenta.";
    } else if (msg.toLowerCase().includes("quota")) {
      msg = "Has alcanzado el límite de envíos permitido por tu proveedor de correo.";
    }
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
