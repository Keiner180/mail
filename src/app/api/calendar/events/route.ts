import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { listCalendarEvents, createCalendarEvent, CalendarEventSummary } from "@/lib/calendar/service";
import { z } from "zod";
import { checkRateLimit, RateLimitPresets } from "@/lib/security/rate-limiter";
import {
  parseJsonBodySafe,
  isValidResourceId,
  sanitizePlainText,
} from "@/lib/security/request-guard";
import { validateRealEmailList } from "@/lib/security/email-validator";

const CreateEventSchema = z.object({
  accountId: z.string().max(128).optional(),
  summary: z
    .string()
    .trim()
    .min(1, "El título del evento es obligatorio")
    .max(200, "El título no puede superar 200 caracteres"),
  description: z.string().max(5000, "La descripción no puede superar 5000 caracteres").optional(),
  start: z.string().min(1, "Fecha de inicio obligatoria"),
  end: z.string().min(1, "Fecha de fin obligatoria"),
  isAllDay: z.boolean().optional(),
  location: z.string().max(300, "La ubicación no puede superar 300 caracteres").optional(),
  attendees: z.array(z.string()).max(50, "Máximo 50 invitados por evento").optional(),
  createMeetLink: z.boolean().optional(),
  colorId: z.enum(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"]).optional(),
});

export async function GET(req: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const { searchParams } = req.nextUrl;
    const accountId = searchParams.get("accountId");
    const timeMin = searchParams.get("timeMin") || undefined;
    const timeMax = searchParams.get("timeMax") || undefined;
    const q = sanitizePlainText(searchParams.get("q"), 200) || undefined;

    if (accountId && !isValidResourceId(accountId)) {
      return NextResponse.json({ error: "ID de cuenta inválido." }, { status: 400 });
    }

    const localEventsDb = await db.calendarEvent.findMany({
      where: {
        userId: user.id,
        ...(q
          ? {
              OR: [
                { summary: { contains: q, mode: "insensitive" } },
                { description: { contains: q, mode: "insensitive" } },
                { location: { contains: q, mode: "insensitive" } },
              ],
            }
          : {}),
      },
      orderBy: { start: "asc" },
    });

    const localEventsFormatted: CalendarEventSummary[] = localEventsDb.map((e) => {
      let parsedAttendees: { email: string }[] = [];
      if (e.attendees) {
        try {
          const arr = JSON.parse(e.attendees);
          if (Array.isArray(arr)) {
            parsedAttendees = arr.map((item: any) => ({
              email: typeof item === "string" ? item : item.email || "",
            }));
          }
        } catch {
          parsedAttendees = [];
        }
      }

      return {
        id: e.id,
        summary: e.summary,
        description: e.description || undefined,
        start: e.start.toISOString(),
        end: e.end.toISOString(),
        isAllDay: e.isAllDay,
        location: e.location || undefined,
        meetUrl: e.meetUrl || undefined,
        colorId: e.colorId || "7",
        attendees: parsedAttendees,
        status: e.status,
      };
    });

    let googleAccount = null;
    if (accountId) {
      googleAccount = await db.connectedAccount.findFirst({
        where: { id: accountId, userId: user.id, provider: "google" },
      });
    } else {
      googleAccount = await db.connectedAccount.findFirst({
        where: { userId: user.id, provider: "google" },
        orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
      });
    }

    if (!googleAccount) {
      return NextResponse.json({
        events: localEventsFormatted,
        account: null,
        isGoogleConnected: false,
        message: "Modo local activo. Puedes vincular una cuenta de Google en cualquier momento.",
      });
    }

    let googleEvents: CalendarEventSummary[] = [];
    let googleError: string | null = null;
    let apiDisabled = false;
    let activationUrl: string | null = null;

    try {
      googleEvents = await listCalendarEvents(googleAccount, { timeMin, timeMax, q });
    } catch (err: any) {
      console.warn("Google Calendar sync warning:", err?.message);
      const msg = err?.message || "";
      if (msg.includes("has not been used in project") || msg.includes("is disabled")) {
        apiDisabled = true;
        const match = msg.match(/https:\/\/[^\s]+/);
        activationUrl = match ? match[0] : "https://console.cloud.google.com/apis/library/calendar-json.googleapis.com";
        googleError = "La API de Google Calendar aún no está habilitada en tu proyecto de Google Cloud.";
      } else {
        googleError = msg;
      }
    }

    const googleIds = new Set(googleEvents.map((g) => g.id));
    const merged = [
      ...googleEvents,
      ...localEventsFormatted.filter(
        (local) => !localEventsDb.find((d) => d.id === local.id && d.googleEventId && googleIds.has(d.googleEventId))
      ),
    ];

    return NextResponse.json({
      events: merged,
      account: {
        id: googleAccount.id,
        email: googleAccount.email,
        name: googleAccount.name,
      },
      isGoogleConnected: true,
      googleError,
      apiDisabled,
      activationUrl,
    });
  } catch (error: any) {
    console.error("Error in calendar events handler:", error);
    return NextResponse.json(
      { error: error?.message || "Error al obtener eventos de calendario" },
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

    const rateLimit = checkRateLimit(
      `cal_create:${user.id}`,
      RateLimitPresets.MUTATION_API
    );
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Demasiadas operaciones en calendario. Espera un momento." },
        { status: 429 }
      );
    }

    const parsedBody = await parseJsonBodySafe<Record<string, unknown>>(req, 64 * 1024);
    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error },
        { status: parsedBody.status }
      );
    }

    const parsed = CreateEventSchema.safeParse(parsedBody.data);

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.errors[0]?.message || "Datos del evento inválidos" },
        { status: 400 }
      );
    }

    const { accountId, ...rawInput } = parsed.data;
    if (accountId && !isValidResourceId(accountId)) {
      return NextResponse.json({ error: "ID de cuenta inválido." }, { status: 400 });
    }

    const startObj = new Date(rawInput.start);
    const endObj = new Date(rawInput.end);
    if (Number.isNaN(startObj.getTime()) || Number.isNaN(endObj.getTime())) {
      return NextResponse.json({ error: "Las fechas del evento no son válidas." }, { status: 400 });
    }
    if (endObj < startObj) {
      return NextResponse.json(
        { error: "La fecha de finalización no puede ser anterior a la de inicio." },
        { status: 400 }
      );
    }

    let validatedAttendees: string[] | undefined = undefined;
    if (rawInput.attendees && rawInput.attendees.length > 0) {
      const attendeesCheck = await validateRealEmailList(rawInput.attendees, {
        checkMx: true,
        blockDisposable: true,
      });
      if (!attendeesCheck.valid) {
        return NextResponse.json(
          { error: attendeesCheck.error || "Uno o más correos de invitados no son válidos." },
          { status: 400 }
        );
      }
      validatedAttendees = attendeesCheck.emails;
    }

    const eventInput = {
      ...rawInput,
      summary: sanitizePlainText(rawInput.summary, 200),
      description: rawInput.description ? sanitizePlainText(rawInput.description, 5000) : undefined,
      location: rawInput.location ? sanitizePlainText(rawInput.location, 300) : undefined,
      attendees: validatedAttendees,
    };

    let googleAccount = null;
    if (accountId) {
      googleAccount = await db.connectedAccount.findFirst({
        where: { id: accountId, userId: user.id, provider: "google" },
      });
    } else {
      googleAccount = await db.connectedAccount.findFirst({
        where: { userId: user.id, provider: "google" },
        orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
      });
    }

    let createdGoogleEvent: CalendarEventSummary | null = null;
    let meetUrl: string | undefined = undefined;

    if (googleAccount) {
      try {
        createdGoogleEvent = await createCalendarEvent(googleAccount, eventInput);
        meetUrl = createdGoogleEvent.meetUrl;
      } catch (err: any) {
        console.warn("Could not create event in Google, falling back to local DB:", err?.message);
      }
    }

    const localDbEvent = await db.calendarEvent.create({
      data: {
        userId: user.id,
        googleEventId: createdGoogleEvent?.id || null,
        summary: eventInput.summary,
        description: eventInput.description || null,
        location: eventInput.location || null,
        start: startObj,
        end: endObj,
        isAllDay: Boolean(eventInput.isAllDay),
        meetUrl: meetUrl || (eventInput.createMeetLink ? `https://meet.google.com/new` : null),
        colorId: eventInput.colorId || "7",
        attendees: validatedAttendees ? JSON.stringify(validatedAttendees) : null,
      },
    });

    const responseEvent: CalendarEventSummary = {
      id: createdGoogleEvent?.id || localDbEvent.id,
      summary: localDbEvent.summary,
      description: localDbEvent.description || undefined,
      start: localDbEvent.start.toISOString(),
      end: localDbEvent.end.toISOString(),
      isAllDay: localDbEvent.isAllDay,
      location: localDbEvent.location || undefined,
      meetUrl: localDbEvent.meetUrl || undefined,
      colorId: localDbEvent.colorId || "7",
      attendees: validatedAttendees?.map((email) => ({ email })),
      status: "confirmed",
    };

    return NextResponse.json({
      success: true,
      event: responseEvent,
      syncedWithGoogle: Boolean(createdGoogleEvent),
    });
  } catch (error: any) {
    console.error("Error creating calendar event:", error);
    return NextResponse.json(
      { error: error.message || "Error al crear el evento de calendario" },
      { status: 500 }
    );
  }
}
