import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { updateCalendarEvent, deleteCalendarEvent } from "@/lib/calendar/service";
import { z } from "zod";
import { checkRateLimit, RateLimitPresets } from "@/lib/security/rate-limiter";
import {
  parseJsonBodySafe,
  isValidResourceId,
  sanitizePlainText,
} from "@/lib/security/request-guard";
import { validateRealEmailList } from "@/lib/security/email-validator";

const UpdateEventSchema = z.object({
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

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const rateLimit = checkRateLimit(
      `cal_patch:${user.id}`,
      RateLimitPresets.MUTATION_API
    );
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Demasiadas modificaciones en calendario. Espera un momento." },
        { status: 429 }
      );
    }

    const { id: eventId } = await context.params;
    if (!isValidResourceId(eventId, 256)) {
      return NextResponse.json({ error: "ID de evento inválido." }, { status: 400 });
    }

    const parsedBody = await parseJsonBodySafe<Record<string, unknown>>(req, 64 * 1024);
    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error },
        { status: parsedBody.status }
      );
    }

    const parsed = UpdateEventSchema.safeParse(parsedBody.data);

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

    const localEvent = await db.calendarEvent.findFirst({
      where: {
        userId: user.id,
        OR: [{ id: eventId }, { googleEventId: eventId }],
      },
    });

    const googleAccount = await db.connectedAccount.findFirst({
      where: { userId: user.id, provider: "google" },
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
    });

    const targetGoogleId = localEvent?.googleEventId || eventId;
    if (googleAccount && targetGoogleId && !localEvent) {
      try {
        await updateCalendarEvent(googleAccount, {
          ...eventInput,
          eventId: targetGoogleId,
        });
      } catch (err) {
        console.warn("Could not update in Google Calendar:", err);
      }
    }

    if (localEvent) {
      await db.calendarEvent.update({
        where: { id: localEvent.id },
        data: {
          summary: eventInput.summary,
          description: eventInput.description || null,
          location: eventInput.location || null,
          start: startObj,
          end: endObj,
          isAllDay: Boolean(eventInput.isAllDay),
          colorId: eventInput.colorId || "7",
          attendees: validatedAttendees ? JSON.stringify(validatedAttendees) : null,
        },
      });
    }

    return NextResponse.json({
      success: true,
      event: {
        id: eventId,
        summary: eventInput.summary,
        description: eventInput.description,
        start: eventInput.start,
        end: eventInput.end,
        isAllDay: Boolean(eventInput.isAllDay),
        location: eventInput.location,
        colorId: eventInput.colorId,
        attendees: validatedAttendees?.map((e) => ({ email: e })),
      },
    });
  } catch (error: any) {
    console.error("Error updating calendar event:", error);
    return NextResponse.json(
      { error: error.message || "Error al actualizar evento" },
      { status: 500 }
    );
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const { id: eventId } = await context.params;
    if (!isValidResourceId(eventId, 256)) {
      return NextResponse.json({ error: "ID de evento inválido." }, { status: 400 });
    }

    const localEvent = await db.calendarEvent.findFirst({
      where: {
        userId: user.id,
        OR: [{ id: eventId }, { googleEventId: eventId }],
      },
    });

    const googleAccount = await db.connectedAccount.findFirst({
      where: { userId: user.id, provider: "google" },
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
    });

    if (googleAccount) {
      const googleId = localEvent?.googleEventId || eventId;
      try {
        await deleteCalendarEvent(googleAccount, googleId);
      } catch (err) {
        console.warn("Could not delete from Google Calendar:", err);
      }
    }

    if (localEvent) {
      await db.calendarEvent.delete({
        where: { id: localEvent.id },
      });
    }

    return NextResponse.json({
      success: true,
      deletedId: eventId,
    });
  } catch (error: any) {
    console.error("Error deleting calendar event:", error);
    return NextResponse.json(
      { error: error.message || "Error al eliminar evento" },
      { status: 500 }
    );
  }
}
