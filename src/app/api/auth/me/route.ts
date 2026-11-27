import { NextResponse } from "next/server";
import { getSessionUser, expireSessionCookieOnResponse } from "@/lib/auth";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

function applyNoCacheHeaders<T extends NextResponse>(res: T): T {
  res.headers.set(
    "Cache-Control",
    "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0"
  );
  res.headers.set("Pragma", "no-cache");
  res.headers.set("Expires", "0");
  return res;
}

export async function GET() {
  try {
    const user = await getSessionUser();
    if (!user) {
      const unauthorized = NextResponse.json(
        { error: "No autorizado" },
        { status: 401 }
      );
      expireSessionCookieOnResponse(unauthorized);
      return applyNoCacheHeaders(unauthorized);
    }

    const accounts = await db.connectedAccount.findMany({
      where: { userId: user.id },
      select: {
        id: true,
        email: true,
        name: true,
        avatar: true,
        provider: true,
        status: true,
        isDefault: true,
        lastSyncAt: true,
        createdAt: true,
      },
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
    });

    return applyNoCacheHeaders(
      NextResponse.json({
        user,
        accounts,
      })
    );
  } catch (error) {
    console.error("Get user error:", error);
    return applyNoCacheHeaders(
      NextResponse.json({ error: "Error al obtener usuario" }, { status: 500 })
    );
  }
}
