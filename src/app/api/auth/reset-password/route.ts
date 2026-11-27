import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { hashToken } from "@/lib/crypto";
import { hashPassword, recordAuditEvent } from "@/lib/auth";
import {
  checkRateLimit,
  RateLimitPresets,
  getClientIp,
} from "@/lib/security/rate-limiter";
import { parseJsonBodySafe } from "@/lib/security/request-guard";
import { validatePasswordStrength } from "@/lib/security/validators";

const RESET_TOKEN_REGEX = /^[a-f0-9]{64}$/i;

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req.headers);
    const userAgent = req.headers.get("user-agent") || undefined;

    const rateLimit = checkRateLimit(
      `reset_pwd:${ip}`,
      RateLimitPresets.PASSWORD_RESET
    );
    if (!rateLimit.allowed) {
      const waitMinutes = Math.ceil(rateLimit.resetMs / 60000);
      return NextResponse.json(
        {
          error: `Demasiados intentos de restablecimiento. Espera ${waitMinutes} minutos.`,
        },
        { status: 429 }
      );
    }

    const parsedBody = await parseJsonBodySafe<{
      token?: string;
      password?: string;
      confirmPassword?: string;
    }>(req, 8 * 1024);

    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error },
        { status: parsedBody.status }
      );
    }

    const { token, password, confirmPassword } = parsedBody.data;
    if (!token || typeof token !== "string" || !RESET_TOKEN_REGEX.test(token)) {
      return NextResponse.json(
        { error: "El token de recuperación es inválido." },
        { status: 400 }
      );
    }

    if (typeof password !== "string" || typeof confirmPassword !== "string") {
      return NextResponse.json(
        { error: "La contraseña y su confirmación son obligatorias." },
        { status: 400 }
      );
    }

    if (password !== confirmPassword) {
      return NextResponse.json(
        { error: "Las contraseñas no coinciden." },
        { status: 400 }
      );
    }

    const tokenHash = hashToken(token);

    const resetRecord = await db.passwordResetToken.findUnique({
      where: { token: tokenHash },
      include: { user: true },
    });

    if (!resetRecord) {
      return NextResponse.json(
        { error: "El enlace de recuperación es inválido o ya ha sido utilizado" },
        { status: 400 }
      );
    }

    if (resetRecord.usedAt || new Date() > resetRecord.expiresAt) {
      return NextResponse.json(
        { error: "El enlace de recuperación ha expirado o ya fue utilizado" },
        { status: 400 }
      );
    }

    const pwdCheck = validatePasswordStrength(password, {
      email: resetRecord.user.email,
      name: resetRecord.user.name,
      lastName: resetRecord.user.lastName,
    });
    if (!pwdCheck.valid) {
      return NextResponse.json({ error: pwdCheck.error }, { status: 400 });
    }

    const passwordHash = await hashPassword(password);

    await db.$transaction([
      db.user.update({
        where: { id: resetRecord.userId },
        data: { passwordHash },
      }),
      db.passwordResetToken.update({
        where: { id: resetRecord.id },
        data: { usedAt: new Date() },
      }),
      db.session.deleteMany({
        where: { userId: resetRecord.userId },
      }),
    ]);

    await recordAuditEvent({
      userId: resetRecord.userId,
      action: "PASSWORD_RESET_COMPLETED",
      ip,
      userAgent,
    });

    return NextResponse.json({
      success: true,
      message:
        "Tu contraseña ha sido restablecida exitosamente. Ahora puedes iniciar sesión con tu nueva contraseña.",
    });
  } catch (error) {
    console.error("Reset password error:", error);
    return NextResponse.json(
      { error: "Error al restablecer la contraseña" },
      { status: 500 }
    );
  }
}
