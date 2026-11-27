import { NextRequest, NextResponse } from "next/server";
import { getSessionUser, recordAuditEvent } from "@/lib/auth";
import { db } from "@/lib/db";
import { ProvisioningEngine } from "@/lib/provisioning/engine";
import { parseJsonBodySafe } from "@/lib/security/request-guard";
import { getClientIp } from "@/lib/security/rate-limiter";

const SAAS_PLANS = [
  {
    id: "STARTER",
    name: "Plan Starter (Básico)",
    maxAccounts: 2,
    maxDailySends: 150,
    storageGB: 5,
    description: "Ideal para profesionales individuales o pruebas.",
    isPopular: false,
  },
  {
    id: "PRO_10",
    name: "Plan Pyme & Equipos (10 Cuentas)",
    maxAccounts: 10,
    maxDailySends: 2500,
    storageGB: 50,
    description: "Conecta hasta 10 cuentas de Google o Microsoft para tu empresa.",
    isPopular: true,
  },
  {
    id: "BUSINESS_25",
    name: "Plan Business (25 Cuentas)",
    maxAccounts: 25,
    maxDailySends: 10000,
    storageGB: 150,
    description: "Para empresas en crecimiento con hasta 25 bandejas activas.",
    isPopular: false,
  },
  {
    id: "ENTERPRISE",
    name: "Plan Enterprise (Cuentas Ilimitadas)",
    maxAccounts: -1,
    maxDailySends: -1,
    storageGB: 1000,
    description: "Cuentas y envíos ilimitados para operaciones corporativas masivas.",
    isPopular: false,
  },
];

export async function GET() {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    await ProvisioningEngine.initializeUser(user.id);

    const [quota, tenantMembership] = await Promise.all([
      db.quotaAllocation.findUnique({
        where: { userId: user.id },
      }),
      db.tenantMembership.findFirst({
        where: { userId: user.id },
        include: { tenant: true },
      }),
    ]);

    const tenant = tenantMembership?.tenant;

    const connectedCount = tenant
      ? await db.connectedAccount.count({
          where: { tenantId: tenant.id, status: { in: ["active", "rate_limited"] } },
        })
      : await db.connectedAccount.count({
          where: { userId: user.id, status: { in: ["active", "rate_limited"] } },
        });

    const maxAcc = tenant ? tenant.maxAccounts : (quota?.maxConnectedAccounts ?? 10);
    const maxSends = tenant ? tenant.maxDailySends : (quota?.maxDailySends ?? 2500);

    let currentPlanId = "PRO_10";
    if (maxAcc === -1) {
      currentPlanId = "ENTERPRISE";
    } else if (maxAcc >= 25) {
      currentPlanId = "BUSINESS_25";
    } else if (maxAcc >= 10) {
      currentPlanId = "PRO_10";
    } else {
      currentPlanId = "STARTER";
    }

    return NextResponse.json({
      success: true,
      userRole: user.role,
      currentPlan: {
        planId: currentPlanId,
        maxAccounts: maxAcc,
        isUnlimited: maxAcc === -1,
        maxDailySends: maxSends,
        connectedCount,
        remainingAccounts: maxAcc === -1 ? "Ilimitadas" : Math.max(0, maxAcc - connectedCount),
      },
      tenant: tenant || {
        name: `Empresa de ${user.name}`,
        tier: currentPlanId,
        maxAccounts: maxAcc,
      },
      availablePlans: SAAS_PLANS,
    });
  } catch (error: unknown) {
    console.error("Error fetching SaaS plans:", error);
    return NextResponse.json(
      { error: "Error al obtener planes" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    if (user.role !== "SUPER_ADMIN" && user.role !== "PLATFORM_ADMIN") {
      return NextResponse.json(
        { error: "Acceso denegado: solo el Super Administrador puede modificar cuotas o planes." },
        { status: 403 }
      );
    }

    const parsedBody = await parseJsonBodySafe<{
      planId?: string;
      customAccountsLimit?: number;
      targetUserId?: string;
    }>(req, 8 * 1024);

    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error },
        { status: parsedBody.status }
      );
    }

    const { planId, customAccountsLimit, targetUserId } = parsedBody.data;
    const recipientUserId =
      typeof targetUserId === "string" && targetUserId.trim() ? targetUserId.trim() : user.id;

    let targetMaxAccounts = 5;
    let targetDailySends = 500;
    let targetStorageBytes = BigInt(10 * 1024 * 1024 * 1024);

    if (customAccountsLimit !== undefined) {
      const parsed = Number(customAccountsLimit);
      if (!Number.isFinite(parsed) || parsed > 100000) {
        return NextResponse.json(
          { error: "Límite de cuentas inválido." },
          { status: 400 }
        );
      }
      targetMaxAccounts = parsed <= 0 ? -1 : Math.floor(parsed);
      targetDailySends = parsed <= 0 ? -1 : Math.floor(parsed) * 250;
    } else if (planId) {
      const selected = SAAS_PLANS.find((p) => p.id === planId);
      if (!selected) {
        return NextResponse.json(
          { error: "El plan seleccionado no existe." },
          { status: 400 }
        );
      }
      targetMaxAccounts = selected.maxAccounts;
      targetDailySends = selected.maxDailySends;
      targetStorageBytes = BigInt(selected.storageGB * 1024 * 1024 * 1024);
    }

    const updatedQuota = await db.quotaAllocation.upsert({
      where: { userId: recipientUserId },
      update: {
        maxConnectedAccounts: targetMaxAccounts,
        maxDailySends: targetDailySends,
        maxStorageBytes: targetStorageBytes,
      },
      create: {
        userId: recipientUserId,
        maxConnectedAccounts: targetMaxAccounts,
        maxDailySends: targetDailySends,
        maxStorageBytes: targetStorageBytes,
      },
    });

    await recordAuditEvent({
      userId: user.id,
      action: "PLAN_UPDATED",
      ip: getClientIp(req.headers),
      userAgent: req.headers.get("user-agent"),
      metadata: {
        planId: planId || "CUSTOM",
        targetUserId: recipientUserId,
        maxConnectedAccounts: targetMaxAccounts,
        updatedBy: user.email,
      },
    });

    return NextResponse.json({
      success: true,
      message:
        targetMaxAccounts === -1
          ? "¡Plan actualizado exitosamente con cuentas ilimitadas!"
          : `¡Plan actualizado exitosamente para soportar hasta ${targetMaxAccounts} cuentas!`,
      quota: {
        maxConnectedAccounts: updatedQuota.maxConnectedAccounts,
        isUnlimited: updatedQuota.maxConnectedAccounts === -1,
      },
    });
  } catch (error: unknown) {
    console.error("Error updating plan:", error);
    return NextResponse.json(
      { error: "Error al actualizar el plan" },
      { status: 500 }
    );
  }
}
