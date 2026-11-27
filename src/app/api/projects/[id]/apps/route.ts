import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { encryptText } from "@/lib/crypto";
import { checkRateLimit, RateLimitPresets } from "@/lib/security/rate-limiter";
import {
  parseJsonBodySafe,
  isValidResourceId,
  sanitizePlainText,
} from "@/lib/security/request-guard";

function isValidRedirectUri(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol === "https:") return true;
    if (
      u.protocol === "http:" &&
      (u.hostname === "localhost" || u.hostname === "127.0.0.1")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const { id: projectId } = await params;
    if (!isValidResourceId(projectId)) {
      return NextResponse.json({ error: "ID de proyecto inválido." }, { status: 400 });
    }

    const project = await db.project.findUnique({
      where: { id: projectId },
      include: { tenant: { include: { memberships: true } } },
    });

    if (!project) {
      return NextResponse.json({ error: "Proyecto no encontrado" }, { status: 404 });
    }

    const isSuperAdmin =
      user.role === "SUPER_ADMIN" || user.role === "PLATFORM_ADMIN";
    const isMember = project.tenant.memberships.some((m) => m.userId === user.id);

    if (!isMember && !isSuperAdmin) {
      return NextResponse.json(
        { error: "No tienes permisos para ver las aplicaciones de este proyecto" },
        { status: 403 }
      );
    }

    const apps = await db.providerApplication.findMany({
      where: { projectId },
      select: {
        id: true,
        provider: true,
        applicationType: true,
        name: true,
        clientId: true,
        redirectUri: true,
        isVerified: true,
        currentAccountCount: true,
        maxAccountLimit: true,
        createdAt: true,
      },
    });

    return NextResponse.json({ success: true, apps });
  } catch (error: unknown) {
    console.error("Error fetching project apps:", error);
    return NextResponse.json(
      { error: "Error al consultar aplicaciones del proyecto" },
      { status: 500 }
    );
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const rateLimit = checkRateLimit(
      `proj_app_create:${user.id}`,
      RateLimitPresets.MUTATION_API
    );
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Demasiadas operaciones seguidas. Espera un momento." },
        { status: 429 }
      );
    }

    const { id: projectId } = await params;
    if (!isValidResourceId(projectId)) {
      return NextResponse.json({ error: "ID de proyecto inválido." }, { status: 400 });
    }

    const parsedBody = await parseJsonBodySafe<{
      provider?: string;
      name?: string;
      clientId?: string;
      clientSecret?: string;
      redirectUri?: string;
    }>(req, 16 * 1024);

    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error },
        { status: parsedBody.status }
      );
    }

    const { provider, name, clientId, clientSecret, redirectUri } = parsedBody.data;

    if (!provider || !["GOOGLE", "MICROSOFT"].includes(provider)) {
      return NextResponse.json(
        { error: "Proveedor inválido (debe ser GOOGLE o MICROSOFT)" },
        { status: 400 }
      );
    }

    const cleanName = sanitizePlainText(name, 80).replace(/[<>{}]/g, "");
    const cleanClientId = typeof clientId === "string" ? clientId.trim() : "";
    const cleanSecret = typeof clientSecret === "string" ? clientSecret.trim() : "";

    if (!cleanClientId || !cleanSecret || cleanName.length < 2) {
      return NextResponse.json(
        { error: "Nombre válido, Client ID y Client Secret son campos obligatorios" },
        { status: 400 }
      );
    }

    if (cleanClientId.length > 256 || cleanSecret.length > 512) {
      return NextResponse.json(
        { error: "Las credenciales exceden la longitud permitida" },
        { status: 400 }
      );
    }

    const project = await db.project.findUnique({
      where: { id: projectId },
      include: { tenant: { include: { memberships: true } } },
    });

    if (!project) {
      return NextResponse.json({ error: "Proyecto no encontrado" }, { status: 404 });
    }

    const isSuperAdmin =
      user.role === "SUPER_ADMIN" || user.role === "PLATFORM_ADMIN";
    const isMember = project.tenant.memberships.some((m) => m.userId === user.id);
    if (!isMember && !isSuperAdmin) {
      return NextResponse.json(
        { error: "No tienes permisos para configurar aplicaciones en este proyecto" },
        { status: 403 }
      );
    }

    const origin = req.nextUrl.origin || process.env.NEXTAUTH_URL || "http://localhost:3005";
    const callbackUri =
      redirectUri && typeof redirectUri === "string"
        ? redirectUri.trim()
        : provider === "GOOGLE"
        ? `${origin}/api/auth/google/callback`
        : `${origin}/api/auth/microsoft/callback`;

    if (!isValidRedirectUri(callbackUri)) {
      return NextResponse.json(
        { error: "La URL de redirección debe ser HTTPS válida (o localhost en desarrollo)." },
        { status: 400 }
      );
    }

    const encryptedSecret = encryptText(cleanSecret);

    const app = await db.providerApplication.upsert({
      where: {
        provider_clientId: {
          provider,
          clientId: cleanClientId,
        },
      },
      update: {
        projectId,
        applicationType: "CUSTOM_BYO",
        name: cleanName,
        clientSecretEnc: encryptedSecret,
        redirectUri: callbackUri,
        isVerified: true,
      },
      create: {
        projectId,
        provider,
        applicationType: "CUSTOM_BYO",
        name: cleanName,
        clientId: cleanClientId,
        clientSecretEnc: encryptedSecret,
        redirectUri: callbackUri,
        isVerified: true,
      },
    });

    await db.auditLog.create({
      data: {
        userId: user.id,
        tenantId: project.tenantId,
        action: "BYO_APP_CONFIGURED",
        metadataJson: JSON.stringify({
          provider,
          appId: app.id,
          clientId: app.clientId,
          projectId,
        }),
      },
    });

    return NextResponse.json({
      success: true,
      app: {
        id: app.id,
        provider: app.provider,
        name: app.name,
        clientId: app.clientId,
        redirectUri: app.redirectUri,
        isVerified: app.isVerified,
      },
    });
  } catch (error: unknown) {
    console.error("Error creating project app:", error);
    return NextResponse.json(
      { error: "Error al registrar aplicación en el proyecto" },
      { status: 500 }
    );
  }
}
