const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Recursively detects prototype pollution keys in parsed JSON payloads.
 */
export function hasPrototypePollutionKeys(value: unknown, depth = 0): boolean {
  if (depth > 10 || value === null || typeof value !== "object") {
    return false;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      if (hasPrototypePollutionKeys(item, depth + 1)) return true;
    }
    return false;
  }

  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (DANGEROUS_KEYS.has(key)) {
      return true;
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && hasPrototypePollutionKeys(descriptor.value, depth + 1)) {
      return true;
    }
  }

  return false;
}

/**
 * Safely reads and parses a JSON request body with byte-size cap and prototype pollution check.
 */
export async function parseJsonBodySafe<T = Record<string, unknown>>(
  req: Request,
  maxBytes = 64 * 1024
): Promise<{ ok: true; data: T } | { ok: false; error: string; status: number }> {
  try {
    const contentLengthHeader = req.headers.get("content-length");
    if (contentLengthHeader) {
      const declaredLength = parseInt(contentLengthHeader, 10);
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        return {
          ok: false,
          error: "El tamaño de la solicitud excede el límite permitido.",
          status: 413,
        };
      }
    }

    const rawText = await req.text();
    const byteLength = Buffer.byteLength(rawText, "utf8");
    if (byteLength > maxBytes) {
      return {
        ok: false,
        error: "El tamaño de la solicitud excede el límite permitido.",
        status: 413,
      };
    }

    if (!rawText.trim()) {
      return {
        ok: false,
        error: "El cuerpo de la solicitud JSON está vacío.",
        status: 400,
      };
    }

    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        ok: false,
        error: "Se esperaba un objeto JSON válido.",
        status: 400,
      };
    }

    if (hasPrototypePollutionKeys(parsed)) {
      return {
        ok: false,
        error: "La solicitud contiene propiedades no permitidas.",
        status: 400,
      };
    }

    return { ok: true, data: parsed as T };
  } catch {
    return {
      ok: false,
      error: "JSON inválido o malformado.",
      status: 400,
    };
  }
}

const SAFE_RESOURCE_ID_REGEX = /^[a-zA-Z0-9._-]+$/;

export function isValidResourceId(
  id: string | null | undefined,
  maxLen = 128
): boolean {
  if (!id || typeof id !== "string") return false;
  if (id.length < 1 || id.length > maxLen) return false;
  if (id === "." || id === ".." || id.includes("..")) return false;
  return SAFE_RESOURCE_ID_REGEX.test(id);
}

export function sanitizePlainText(
  raw: string | undefined | null,
  maxLen: number
): string {
  if (!raw || typeof raw !== "string") return "";
  return raw
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]+/g, "")
    .trim()
    .slice(0, maxLen);
}
