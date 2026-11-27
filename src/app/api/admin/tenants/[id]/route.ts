import { NextRequest, NextResponse } from "next/server";
import { getSessionUser, recordAuditEvent } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  parseJsonBodySafe,
  isValidResourceId,
  sanitizePlainText,
} from "@/lib/security/request-guard";
import { getClientIp } from "@/lib/security/rate-limiter";

const ALLOWED_TIERS = new Set(["STARTER", "PRO_10", "BUSINESS_25", "ENTERPRISE"]);
const ALLOWED_STATUSES = new Set(["ACTIVE", "SUSPENDED", "CANCELLED"]);

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    if (user.role !== "SUPER_ADMIN" && user.role !== "PLATFORM_ADMIN") {
      return NextResponse.json(
        { error: "Acceso denegado: solo el Super Administrador puede actualizar planes de empresas." },
        { status: 403 }
      );
    }

    const { id: tenantId } = await params;
    if (!isValidResourceId(tenantId)) {
      return NextResponse.json({ error: "ID de empresa inválido." }, { status: 400 });
    }

    const parsedBody = await parseJsonBodySafe<{
      name?: string;
      tier?: string;
      maxAccounts?: number;
      maxDailySends?: number;
      status?: string;
    }>(req, 16 * 1024);

    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error },
        { status: parsedBody.status }
      );
    }

    const { name, tier, maxAccounts, maxDailySends, status } = parsedBody.data;

    const existingTenant = await db.tenant.findUnique({
      where: { id: tenantId },
    });

    if (!existingTenant) {
      return NextResponse.json({ error: "Empresa no encontrada." }, { status: 404 });
    }

    const updatedData: Record<string, unknown> = {};
    if (name !== undefined) {
      const cleanName = sanitizePlainText(name, 100).replace(/[<>{}]/g, "");
      if (cleanName.length < 2) {
        return NextResponse.json(
          { error: "El nombre debe tener entre 2 y 100 caracteres." },
          { status: 400 }
        );
      }
      updatedData.name = cleanName;
    }

    if (status !== undefined) {
      if (typeof status !== "string" || !ALLOWED_STATUSES.has(status)) {
        return NextResponse.json({ error: "Estado de empresa inválido." }, { status: 400 });
      }
      updatedData.status = status;
    }

    if (tier !== undefined) {
      if (typeof tier !== "string" || !ALLOWED_TIERS.has(tier)) {
        return NextResponse.json({ error: "Tier de plan inválido." }, { status: 400 });
      }
      updatedData.tier = tier;
    }

    if (maxAccounts !== undefined) {
      const parsed = Number(maxAccounts);
      if (!Number.isFinite(parsed) || (parsed !== -1 && (parsed <= 0 || parsed > 100000))) {
        return NextResponse.json(
          { error: "maxAccounts debe ser -1 o un entero entre 1 y 100000." },
          { status: 400 }
        );
      }
      updatedData.maxAccounts = parsed === -1 ? -1 : Math.floor(parsed);
      if (updatedData.maxAccounts === -1) {
        updatedData.tier = "ENTERPRISE";
      } else if ((updatedData.maxAccounts as number) >= 25) {
        updatedData.tier = "BUSINESS_25";
      } else if ((updatedData.maxAccounts as number) >= 10) {
        updatedData.tier = "PRO_10";
      } else {
        updatedData.tier = "STARTER";
      }
    }

    if (maxDailySends !== undefined) {
      const parsedSends = Number(maxDailySends);
      if (!Number.isFinite(parsedSends) || (parsedSends !== -1 && (parsedSends <= 0 || parsedSends > 1000000))) {
        return NextResponse.json(
          { error: "maxDailySends debe ser -1 o un entero entre 1 y 1000000." },
          { status: 400 }
        );
      }
      updatedData.maxDailySends = parsedSends === -1 ? -1 : Math.floor(parsedSends);
    }

    const updatedTenant = await db.tenant.update({
      where: { id: tenantId },
      data: updatedData,
    });

    await recordAuditEvent({
      userId: user.id,
      tenantId: updatedTenant.id,
      action: "TENANT_UPDATED_BY_SUPERADMIN",
      ip: getClientIp(req.headers),
      userAgent: req.headers.get("user-agent"),
      metadata: {
        updatedFields: updatedData,
        adminEmail: user.email,
      },
    });

    return NextResponse.json({
      success: true,
      message: `Empresa "${updatedTenant.name}" actualizada con éxito. Plan: ${updatedTenant.tier}, Capacidad: ${
        updatedTenant.maxAccounts === -1 ? "Cuentas Ilimitadas (∞)" : `${updatedTenant.maxAccounts} cuentas`
      }.`,
      tenant: updatedTenant,
    });
  } catch (error: unknown) {
    console.error("Error updating tenant by Super Admin:", error);
    return NextResponse.json(
      { error: "Error al actualizar la empresa" },
      { status: 500 }
    );
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    if (user.role !== "SUPER_ADMIN" && user.role !== "PLATFORM_ADMIN") {
      return NextResponse.json({ error: "Acceso denegado" }, { status: 403 });
    }

    const { id: tenantId } = await params;
    if (!isValidResourceId(tenantId)) {
      return NextResponse.json({ error: "ID de empresa inválido." }, { status: 400 });
    }

    await db.tenant.delete({
      where: { id: tenantId },
    });

    await recordAuditEvent({
      userId: user.id,
      action: "TENANT_DELETED_BY_SUPERADMIN",
      ip: getClientIp(req.headers),
      userAgent: req.headers.get("user-agent"),
      metadata: { tenantId, adminEmail: user.email },
    });

    return NextResponse.json({
      success: true,
      message: "Empresa eliminada exitosamente.",
    });
  } catch (error: unknown) {
    console.error("Error deleting tenant:", error);
    return NextResponse.json(
      { error: "Error al eliminar la empresa" },
      { status: 500 }
    );
  }
}
