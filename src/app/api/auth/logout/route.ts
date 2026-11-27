import { NextRequest, NextResponse } from "next/server";
import {
  getSessionUser,
  removeSessionCookie,
  recordAuditEvent,
} from "@/lib/auth";
import { getClientIp } from "@/lib/security/rate-limiter";
import { parseJsonBodySafe } from "@/lib/security/request-guard";

function applyLogoutHeaders(res: NextResponse): NextResponse {
  res.headers.set(
    "Cache-Control",
    "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0"
  );
  res.headers.set("Pragma", "no-cache");
  res.headers.set("Expires", "0");
  res.headers.set("Clear-Site-Data", '"cache"');
  return res;
}

export async function POST(req: NextRequest) {
  try {
    const user = await getSessionUser();
    let allDevices = false;

    const parsed = await parseJsonBodySafe<{ allDevices?: boolean }>(req, 4096);
    if (parsed.ok) {
      allDevices = Boolean(parsed.data.allDevices);
    }

    await removeSessionCookie(allDevices);

    if (user) {
      await recordAuditEvent({
        userId: user.id,
        action: allDevices ? "USER_LOGOUT_ALL_DEVICES" : "USER_LOGOUT",
        ip: getClientIp(req.headers),
        userAgent: req.headers.get("user-agent"),
      });
    }

    return applyLogoutHeaders(NextResponse.json({ success: true }));
  } catch (error) {
    console.error("Logout error:", error);
    return applyLogoutHeaders(
      NextResponse.json({ error: "Error al cerrar sesión" }, { status: 500 })
    );
  }
}

export async function GET(req: NextRequest) {
  try {
    const user = await getSessionUser();
    await removeSessionCookie(false);
    if (user) {
      await recordAuditEvent({
        userId: user.id,
        action: "USER_LOGOUT",
        ip: getClientIp(req.headers),
        userAgent: req.headers.get("user-agent"),
      });
    }
  } catch (error) {
    console.error("Logout GET error:", error);
  }
  const redirectRes = NextResponse.redirect(
    new URL("/auth/login?reason=logged_out", req.nextUrl.origin)
  );
  return applyLogoutHeaders(redirectRes);
}
