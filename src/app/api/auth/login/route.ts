import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  verifyPasswordTimingSafe,
  createSession,
  setSessionCookie,
  recordAuditEvent,
} from "@/lib/auth";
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
    const rateLimit = checkRateLimit(`login:${ip}`, RateLimitPresets.AUTH_LOGIN);

    if (!rateLimit.allowed) {
      const waitSeconds = Math.ceil(rateLimit.resetMs / 1000);
      return NextResponse.json(
        {
          error: `Demasiados intentos fallidos. Por favor espera ${waitSeconds} segundos antes de intentar nuevamente.`,
        },
        { status: 429, headers: { "Retry-After": waitSeconds.toString() } }
      );
    }

    const parsedBody = await parseJsonBodySafe<{
      email?: string;
      password?: string;
    }>(req, 16 * 1024);

    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error },
        { status: parsedBody.status }
      );
    }

    const { email, password } = parsedBody.data;
    if (!email || typeof email !== "string" || !password || typeof password !== "string") {
      return NextResponse.json(
        { error: "Credenciales incompletas." },
        { status: 400 }
      );
    }

    const normalizedEmail = email.toLowerCase().trim();
    if (normalizedEmail.length > 254 || password.length < 1 || password.length > 128) {
      return NextResponse.json(
        { error: "Correo electrónico o contraseña inválidos." },
        { status: 400 }
      );
    }

    // Basic format sanity check (allows existing accounts even if legacy)
    const emailFormat = validateEmailFormatStrict(normalizedEmail);
    if (!emailFormat.valid && !emailFormat.suggestion && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(normalizedEmail)) {
      return NextResponse.json(
        { error: "Correo electrónico o contraseña incorrectos" },
        { status: 401 }
      );
    }

    const emailRateLimit = checkRateLimit(
      `login_email:${normalizedEmail}`,
      RateLimitPresets.AUTH_LOGIN_EMAIL
    );
    if (!emailRateLimit.allowed) {
      const waitSeconds = Math.ceil(emailRateLimit.resetMs / 1000);
      return NextResponse.json(
        {
          error: `Demasiados intentos para este correo. Espera ${waitSeconds} segundos antes de reintentar.`,
        },
        { status: 429, headers: { "Retry-After": waitSeconds.toString() } }
      );
    }

    const user = await db.user.findUnique({
      where: { email: normalizedEmail },
    });

    const isValid = await verifyPasswordTimingSafe(password, user?.passwordHash);
    if (!user || !isValid) {
      await recordAuditEvent({
        userId: user?.id || null,
        action: "LOGIN_FAILED",
        ip,
        userAgent,
        metadata: { email: normalizedEmail },
      });
      return NextResponse.json(
        { error: "Correo electrónico o contraseña incorrectos" },
        { status: 401 }
      );
    }

    if (user.status !== "ACTIVE") {
      await recordAuditEvent({
        userId: user.id,
        action: "LOGIN_BLOCKED_INACTIVE",
        ip,
        userAgent,
        metadata: { status: user.status },
      });
      return NextResponse.json(
        { error: "Tu cuenta se encuentra suspendida o inactiva. Contacta al administrador." },
        { status: 403 }
      );
    }

    const rawToken = await createSession(user.id, userAgent, ip);
    await setSessionCookie(rawToken);

    await recordAuditEvent({
      userId: user.id,
      action: "LOGIN_SUCCESS",
      ip,
      userAgent,
    });

    return NextResponse.json({
      success: true,
      user: {
        id: user.id,
        name: user.name,
        lastName: user.lastName,
        email: user.email,
      },
    });
  } catch (error) {
    console.error("Login error:", error);
    return NextResponse.json(
      { error: "Error interno al iniciar sesión" },
      { status: 500 }
    );
  }
}
