import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { generateRandomToken, hashToken } from "@/lib/crypto";
import { sendPasswordResetEmail } from "@/lib/email";
import { recordAuditEvent } from "@/lib/auth";
import {
  checkRateLimit,
  RateLimitPresets,
  getClientIp,
} from "@/lib/security/rate-limiter";
import { parseJsonBodySafe } from "@/lib/security/request-guard";
import { validateEmailFormatStrict } from "@/lib/security/validators";

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req.headers);
    const userAgent = req.headers.get("user-agent") || undefined;

    const ipRate = checkRateLimit(`pwd_reset:${ip}`, RateLimitPresets.PASSWORD_RESET);
    if (!ipRate.allowed) {
      const waitMinutes = Math.ceil(ipRate.resetMs / 60000);
      return NextResponse.json(
        {
          error: `Demasiadas solicitudes de recuperación. Espera ${waitMinutes} minutos antes de reintentar.`,
        },
        { status: 429 }
      );
    }

    const parsedBody = await parseJsonBodySafe<{ email?: string }>(req, 8 * 1024);
    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error },
        { status: parsedBody.status }
      );
    }

    const rawEmail = parsedBody.data.email;
    if (!rawEmail || typeof rawEmail !== "string") {
      return NextResponse.json(
        { error: "El correo electrónico es obligatorio." },
        { status: 400 }
      );
    }

    const formatCheck = validateEmailFormatStrict(rawEmail);
    if (!formatCheck.valid) {
      return NextResponse.json(
        { error: formatCheck.error || "Correo electrónico inválido." },
        { status: 400 }
      );
    }

    const email = formatCheck.email;

    const emailRate = checkRateLimit(
      `pwd_reset_email:${email}`,
      RateLimitPresets.PASSWORD_RESET
    );
    if (!emailRate.allowed) {
      return NextResponse.json({
        success: true,
        message:
          "Si tu correo está registrado, recibirás un enlace para restablecer tu contraseña en los próximos minutos.",
      });
    }

    const user = await db.user.findUnique({
      where: { email },
    });

    if (user && user.status === "ACTIVE") {
      await db.passwordResetToken.deleteMany({
        where: { userId: user.id },
      });

      const rawToken = generateRandomToken(32);
      const tokenHash = hashToken(rawToken);

      const expiresAt = new Date();
      expiresAt.setHours(expiresAt.getHours() + 1);

      await db.passwordResetToken.create({
        data: {
          userId: user.id,
          token: tokenHash,
          expiresAt,
        },
      });

      const origin = req.nextUrl.origin || process.env.NEXTAUTH_URL || "http://localhost:3005";
      const resetUrl = `${origin}/auth/reset-password?token=${rawToken}`;

      await sendPasswordResetEmail(user.email, user.name, resetUrl);

      await recordAuditEvent({
        userId: user.id,
        action: "PASSWORD_RESET_REQUESTED",
        ip,
        userAgent,
      });
    }

    return NextResponse.json({
      success: true,
      message:
        "Si tu correo está registrado, recibirás un enlace para restablecer tu contraseña en los próximos minutos.",
    });
  } catch (error) {
    console.error("Forgot password error:", error);
    return NextResponse.json(
      { error: "Error al procesar la solicitud de recuperación" },
      { status: 500 }
    );
  }
}
