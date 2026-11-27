import { NextRequest, NextResponse } from "next/server";
import {
  getSessionUser,
  verifyPassword,
  hashPassword,
  revokeAllUserSessions,
  createSession,
  setSessionCookie,
  recordAuditEvent,
} from "@/lib/auth";
import { db } from "@/lib/db";
import {
  checkRateLimit,
  RateLimitPresets,
  getClientIp,
} from "@/lib/security/rate-limiter";
import { parseJsonBodySafe } from "@/lib/security/request-guard";
import {
  validatePersonName,
  validatePasswordStrength,
} from "@/lib/security/validators";

export async function POST(req: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const ip = getClientIp(req.headers);
    const userAgent = req.headers.get("user-agent") || undefined;

    const rateLimit = checkRateLimit(
      `profile_update:${user.id}`,
      RateLimitPresets.AUTH_PROFILE
    );
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Demasiadas actualizaciones seguidas. Espera un momento." },
        { status: 429 }
      );
    }

    const parsedBody = await parseJsonBodySafe<{
      name?: string;
      lastName?: string;
      currentPassword?: string;
      newPassword?: string;
    }>(req, 16 * 1024);

    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error },
        { status: parsedBody.status }
      );
    }

    const { name, lastName, currentPassword, newPassword } = parsedBody.data;

    const nameCheck = validatePersonName(name, "Nombre");
    if (!nameCheck.valid) {
      return NextResponse.json({ error: nameCheck.error }, { status: 400 });
    }

    const lastNameCheck = validatePersonName(lastName, "Apellido");
    if (!lastNameCheck.valid) {
      return NextResponse.json({ error: lastNameCheck.error }, { status: 400 });
    }

    const updateData: { name: string; lastName: string; passwordHash?: string } = {
      name: nameCheck.value,
      lastName: lastNameCheck.value,
    };

    let passwordChanged = false;

    if (newPassword) {
      if (typeof newPassword !== "string") {
        return NextResponse.json(
          { error: "Formato de nueva contraseña inválido." },
          { status: 400 }
        );
      }

      if (!currentPassword || typeof currentPassword !== "string") {
        return NextResponse.json(
          { error: "Debes ingresar tu contraseña actual para cambiarla" },
          { status: 400 }
        );
      }

      if (newPassword === currentPassword) {
        return NextResponse.json(
          { error: "La nueva contraseña debe ser diferente a la contraseña actual." },
          { status: 400 }
        );
      }

      const pwdCheck = validatePasswordStrength(newPassword, {
        email: user.email,
        name: nameCheck.value,
        lastName: lastNameCheck.value,
      });
      if (!pwdCheck.valid) {
        return NextResponse.json({ error: pwdCheck.error }, { status: 400 });
      }

      const currentUser = await db.user.findUnique({
        where: { id: user.id },
      });

      if (!currentUser) {
        return NextResponse.json({ error: "Usuario no encontrado" }, { status: 404 });
      }

      const validCurrent = await verifyPassword(currentPassword, currentUser.passwordHash);
      if (!validCurrent) {
        await recordAuditEvent({
          userId: user.id,
          action: "PASSWORD_CHANGE_FAILED",
          ip,
          userAgent,
        });
        return NextResponse.json(
          { error: "La contraseña actual no es correcta" },
          { status: 400 }
        );
      }

      updateData.passwordHash = await hashPassword(newPassword);
      passwordChanged = true;
    }

    const updated = await db.user.update({
      where: { id: user.id },
      data: updateData,
      select: {
        id: true,
        name: true,
        lastName: true,
        email: true,
      },
    });

    // Rotate session tokens on password change
    if (passwordChanged) {
      await revokeAllUserSessions(user.id);
      const newToken = await createSession(user.id, userAgent, ip);
      await setSessionCookie(newToken);
      await recordAuditEvent({
        userId: user.id,
        action: "PASSWORD_CHANGED",
        ip,
        userAgent,
      });
    } else {
      await recordAuditEvent({
        userId: user.id,
        action: "PROFILE_UPDATED",
        ip,
        userAgent,
      });
    }

    return NextResponse.json({
      success: true,
      user: updated,
    });
  } catch (error) {
    console.error("Profile update error:", error);
    return NextResponse.json({ error: "Error al actualizar perfil" }, { status: 500 });
  }
}
