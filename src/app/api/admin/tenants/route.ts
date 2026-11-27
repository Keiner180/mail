import { NextRequest, NextResponse } from "next/server";
import { getSessionUser, recordAuditEvent } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  parseJsonBodySafe,
  sanitizePlainText,
} from "@/lib/security/request-guard";
import { validateEmailFormatStrict } from "@/lib/security/validators";
import { getClientIp } from "@/lib/security/rate-limiter";

const ALLOWED_TIERS = new Set(["STARTER", "PRO_10", "BUSINESS_25", "ENTERPRISE"]);

export async function GET() {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    if (user.role !== "SUPER_ADMIN" && user.role !== "PLATFORM_ADMIN") {
      return NextResponse.json(
        { error: "Acceso denegado: solo el Super Administrador puede gestionar empresas y planes." },
        { status: 403 }
      );
    }

    const [tenants, totalAccounts, totalUsers] = await Promise.all([
      db.tenant.findMany({
        include: {
          memberships: {
            include: {
              user: {
                select: {
                  id: true,
                  name: true,
                  lastName: true,
                  email: true,
                },
              },
            },
          },
          connectedAccounts: {
            select: {
              id: true,
              email: true,
              provider: true,
              status: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
      }),
      db.connectedAccount.count(),
      db.user.count(),
    ]);

    const formattedTenants = tenants.map((t) => {
      const activeAccountsCount = t.connectedAccounts.filter(
        (a) => a.status === "active" || a.status === "rate_limited"
      ).length;

      return {
        id: t.id,
        name: t.name,
        slug: t.slug,
        status: t.status,
        tier: t.tier,
        maxAccounts: t.maxAccounts,
        isUnlimited: t.maxAccounts === -1,
        maxDailySends: t.maxDailySends,
        contactEmail: t.contactEmail,
        createdAt: t.createdAt,
        owner: t.memberships[0]?.user || null,
        totalMembers: t.memberships.length,
        connectedAccountsCount: activeAccountsCount,
        connectedAccounts: t.connectedAccounts,
      };
    });

    return NextResponse.json({
      success: true,
      stats: {
        totalTenants: tenants.length,
        totalAccounts,
        totalUsers,
      },
      tenants: formattedTenants,
    });
  } catch (error: unknown) {
    console.error("Error fetching tenants for Super Admin:", error);
    return NextResponse.json(
      { error: "Error al consultar empresas" },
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
        { error: "Acceso denegado: solo el Super Administrador puede crear empresas." },
        { status: 403 }
      );
    }

    const parsedBody = await parseJsonBodySafe<{
      name?: string;
      ownerEmail?: string;
      tier?: string;
      maxAccounts?: number;
      maxDailySends?: number;
    }>(req, 16 * 1024);

    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error },
        { status: parsedBody.status }
      );
    }

    const { name, ownerEmail, tier, maxAccounts, maxDailySends } = parsedBody.data;
    const cleanName = sanitizePlainText(name, 100).replace(/[<>{}]/g, "");

    if (!cleanName || cleanName.length < 2) {
      return NextResponse.json(
        { error: "El nombre de la empresa es obligatorio (2 a 100 caracteres)." },
        { status: 400 }
      );
    }

    if (tier !== undefined && (!ALLOWED_TIERS.has(tier) || typeof tier !== "string")) {
      return NextResponse.json(
        { error: "Tier de plan inválido." },
        { status: 400 }
      );
    }

    let ownerUser = null;
    if (ownerEmail !== undefined && ownerEmail !== null && ownerEmail !== "") {
      if (typeof ownerEmail !== "string") {
        return NextResponse.json(
          { error: "El correo del propietario no es válido." },
          { status: 400 }
        );
      }
      const emailCheck = validateEmailFormatStrict(ownerEmail);
      if (!emailCheck.valid) {
        return NextResponse.json(
          { error: emailCheck.error || "Correo del propietario inválido." },
          { status: 400 }
        );
      }
      ownerUser = await db.user.findUnique({
        where: { email: emailCheck.email },
      });
      if (!ownerUser) {
        return NextResponse.json(
          { error: `No se encontró ningún usuario registrado con el correo: ${emailCheck.email}` },
          { status: 404 }
        );
      }
    } else {
      ownerUser = await db.user.findUnique({ where: { id: user.id } });
    }

    let parsedMaxAccounts = 10;
    if (maxAccounts !== undefined) {
      const n = Number(maxAccounts);
      if (!Number.isFinite(n) || (n !== -1 && (n < 1 || n > 100000))) {
        return NextResponse.json(
          { error: "maxAccounts debe ser -1 o un entero entre 1 y 100000." },
          { status: 400 }
        );
      }
      parsedMaxAccounts = Math.floor(n);
    }

    let parsedDailySends = 2500;
    if (maxDailySends !== undefined) {
      const n = Number(maxDailySends);
      if (!Number.isFinite(n) || (n !== -1 && (n < 1 || n > 1000000))) {
        return NextResponse.json(
          { error: "maxDailySends debe ser -1 o un entero entre 1 y 1000000." },
          { status: 400 }
        );
      }
      parsedDailySends = Math.floor(n);
    }

    const slug = `${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${Date.now().toString(36)}`;

    const tenant = await db.tenant.create({
      data: {
        name: cleanName,
        slug,
        tier: tier || (parsedMaxAccounts === -1 ? "ENTERPRISE" : "PRO_10"),
        maxAccounts: parsedMaxAccounts,
        maxDailySends: parsedDailySends,
        status: "ACTIVE",
        contactEmail: ownerUser ? ownerUser.email : user.email,
        memberships: ownerUser
          ? {
              create: {
                userId: ownerUser.id,
                role: "OWNER",
              },
            }
          : undefined,
      },
    });

    await recordAuditEvent({
      userId: user.id,
      tenantId: tenant.id,
      action: "TENANT_CREATED_BY_ADMIN",
      ip: getClientIp(req.headers),
      userAgent: req.headers.get("user-agent"),
      metadata: {
        tenantId: tenant.id,
        name: tenant.name,
        maxAccounts: tenant.maxAccounts,
        createdBy: user.email,
      },
    });

    return NextResponse.json({
      success: true,
      message: `Empresa "${tenant.name}" creada exitosamente con capacidad para ${
        tenant.maxAccounts === -1 ? "cuentas ilimitadas" : `${tenant.maxAccounts} cuentas`
      }.`,
      tenant,
    });
  } catch (error: unknown) {
    console.error("Error creating tenant by Super Admin:", error);
    return NextResponse.json(
      { error: "Error al crear la empresa" },
      { status: 500 }
    );
  }
}
