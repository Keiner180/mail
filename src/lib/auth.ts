import bcrypt from "bcryptjs";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { db } from "./db";
import { generateRandomToken, hashToken } from "./crypto";

export const SESSION_COOKIE_NAME = "jabvox_mail_session";
const SESSION_DURATION_DAYS = 14;
const MAX_ACTIVE_SESSIONS_PER_USER = 10;
const SESSION_TOKEN_REGEX = /^[a-f0-9]{96}$/i;

// Precomputed valid bcrypt hash (cost 12) used for constant-time comparison when user does not exist
const DUMMY_BCRYPT_HASH =
  "$2a$12$R9h/cIPz0gi.URNNX3kh2OPST9/PgBkqquzi.Ss7KIUgO2t0jWMUW";

export function isValidSessionTokenFormat(token: string | undefined): boolean {
  return Boolean(token && SESSION_TOKEN_REGEX.test(token));
}

export async function hashPassword(password: string): Promise<string> {
  const salt = await bcrypt.genSalt(12);
  return bcrypt.hash(password, salt);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export async function verifyPasswordTimingSafe(
  password: string,
  hash: string | null | undefined
): Promise<boolean> {
  if (!hash) {
    await bcrypt.compare(password, DUMMY_BCRYPT_HASH).catch(() => {});
    return false;
  }
  return bcrypt.compare(password, hash);
}

export async function createSession(
  userId: string,
  userAgent?: string,
  ip?: string
): Promise<string> {
  const rawToken = generateRandomToken(48);
  const tokenHash = hashToken(rawToken);

  const now = new Date();
  const expiresAt = new Date(now);
  expiresAt.setDate(expiresAt.getDate() + SESSION_DURATION_DAYS);

  // Clean up expired sessions for this user
  await db.session
    .deleteMany({
      where: {
        userId,
        expiresAt: { lte: now },
      },
    })
    .catch(() => {});

  // Enforce concurrent session cap per user
  const activeSessions = await db.session.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });

  if (activeSessions.length >= MAX_ACTIVE_SESSIONS_PER_USER) {
    const toDelete = activeSessions
      .slice(MAX_ACTIVE_SESSIONS_PER_USER - 1)
      .map((s) => s.id);
    if (toDelete.length > 0) {
      await db.session
        .deleteMany({
          where: { id: { in: toDelete } },
        })
        .catch(() => {});
    }
  }

  await db.session.create({
    data: {
      userId,
      token: tokenHash,
      userAgent: userAgent ? userAgent.substring(0, 255) : null,
      ip: ip ? ip.substring(0, 45) : null,
      expiresAt,
    },
  });

  return rawToken;
}

export async function setSessionCookie(rawToken: string): Promise<void> {
  const cookieStore = await cookies();
  const expires = new Date();
  expires.setDate(expires.getDate() + SESSION_DURATION_DAYS);

  cookieStore.set(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires,
  });
}

export function expireSessionCookieOnResponse<T extends NextResponse>(response: T): T {
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: new Date(0),
    maxAge: 0,
  });
  return response;
}

export async function revokeAllUserSessions(userId: string): Promise<void> {
  await db.session
    .deleteMany({
      where: { userId },
    })
    .catch(() => {});
}

export async function removeSessionCookie(allDevices = false): Promise<void> {
  const cookieStore = await cookies();
  const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  if (rawToken && isValidSessionTokenFormat(rawToken)) {
    const tokenHash = hashToken(rawToken);
    if (allDevices) {
      const existing = await db.session
        .findUnique({
          where: { token: tokenHash },
          select: { userId: true },
        })
        .catch(() => null);
      if (existing?.userId) {
        await revokeAllUserSessions(existing.userId);
      }
    } else {
      await db.session
        .deleteMany({
          where: { token: tokenHash },
        })
        .catch(() => {});
    }
  }

  cookieStore.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: new Date(0),
    maxAge: 0,
  });
  cookieStore.delete(SESSION_COOKIE_NAME);
}

export interface AuthUser {
  id: string;
  name: string;
  lastName: string;
  email: string;
  role: string;
  status: string;
}

export async function getSessionUser(): Promise<AuthUser | null> {
  try {
    const cookieStore = await cookies();
    const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
    if (!rawToken || !isValidSessionTokenFormat(rawToken)) {
      return null;
    }

    const tokenHash = hashToken(rawToken);
    const session = await db.session.findUnique({
      where: { token: tokenHash },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            lastName: true,
            email: true,
            role: true,
            status: true,
          },
        },
      },
    });

    if (!session) return null;

    if (new Date() > session.expiresAt || session.user.status !== "ACTIVE") {
      await db.session.delete({ where: { id: session.id } }).catch(() => {});
      return null;
    }

    return session.user;
  } catch (error) {
    console.error("Error retrieving session user:", error);
    return null;
  }
}

export async function recordAuditEvent(params: {
  userId?: string | null;
  tenantId?: string | null;
  action: string;
  ip?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    await db.auditLog.create({
      data: {
        userId: params.userId || null,
        tenantId: params.tenantId || null,
        action: params.action,
        ipAddress: params.ip ? params.ip.substring(0, 45) : null,
        userAgent: params.userAgent ? params.userAgent.substring(0, 255) : null,
        metadataJson: params.metadata ? JSON.stringify(params.metadata) : null,
      },
    });
  } catch (err) {
    console.error("[AuditLog] Failed to record event:", params.action, err);
  }
}
