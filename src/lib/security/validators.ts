export const NAME_REGEX = /^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ'\-\s]+$/;

export function validatePersonName(
  raw: string | undefined | null,
  label = "Nombre"
): { valid: boolean; value: string; error?: string } {
  if (!raw || typeof raw !== "string") {
    return { valid: false, value: "", error: `El campo ${label} es obligatorio.` };
  }

  const normalized = raw.trim().replace(/\s+/g, " ");
  if (normalized.length < 2) {
    return {
      valid: false,
      value: normalized,
      error: `${label} debe tener al menos 2 caracteres.`,
    };
  }

  if (normalized.length > 60) {
    return {
      valid: false,
      value: normalized,
      error: `${label} no puede superar los 60 caracteres.`,
    };
  }

  if (/[\x00-\x1F\x7F<>{};]/.test(normalized) || !NAME_REGEX.test(normalized)) {
    return {
      valid: false,
      value: normalized,
      error: `${label} solo puede contener letras, espacios, guiones o apóstrofes.`,
    };
  }

  return { valid: true, value: normalized };
}

export const COMMON_WEAK_PASSWORDS = new Set([
  "12345678",
  "123456789",
  "1234567890",
  "password",
  "password1",
  "password1!",
  "password123",
  "passw0rd!",
  "admin123",
  "admin123!",
  "qwerty123",
  "qwerty123!",
  "welcome1!",
  "abc12345!",
  "iloveyou1!",
  "changeme1!",
  "letmein1!",
  "jabvox123!",
  "correo123!",
  "usuario123!",
]);

export interface PasswordChecks {
  minLength: boolean;
  maxLength: boolean;
  hasUpper: boolean;
  hasLower: boolean;
  hasNumber: boolean;
  hasSpecial: boolean;
  noSpaces: boolean;
}

export function getPasswordChecks(password: string): PasswordChecks {
  return {
    minLength: password.length >= 8,
    maxLength: password.length <= 128,
    hasUpper: /[A-Z]/.test(password),
    hasLower: /[a-z]/.test(password),
    hasNumber: /[0-9]/.test(password),
    hasSpecial: /[^A-Za-z0-9\s]/.test(password),
    noSpaces: password === password.trim() && !/\s/.test(password),
  };
}

export function validatePasswordStrength(
  password: string,
  context?: { email?: string; name?: string; lastName?: string }
): { valid: boolean; error?: string } {
  if (!password || typeof password !== "string") {
    return { valid: false, error: "La contraseña es requerida." };
  }

  const checks = getPasswordChecks(password);
  if (!checks.minLength) {
    return { valid: false, error: "La contraseña debe tener al menos 8 caracteres." };
  }
  if (!checks.maxLength) {
    return { valid: false, error: "La contraseña no puede superar los 128 caracteres." };
  }
  if (!checks.noSpaces) {
    return { valid: false, error: "La contraseña no puede contener espacios." };
  }
  if (!checks.hasUpper) {
    return { valid: false, error: "La contraseña debe incluir al menos una letra mayúscula." };
  }
  if (!checks.hasLower) {
    return { valid: false, error: "La contraseña debe incluir al menos una letra minúscula." };
  }
  if (!checks.hasNumber) {
    return { valid: false, error: "La contraseña debe incluir al menos un número." };
  }
  if (!checks.hasSpecial) {
    return {
      valid: false,
      error: "La contraseña debe incluir al menos un símbolo especial (ej. !@#$%&*).",
    };
  }

  const lower = password.toLowerCase();
  if (COMMON_WEAK_PASSWORDS.has(lower)) {
    return {
      valid: false,
      error: "Esta contraseña es demasiado común. Elige una combinación más segura.",
    };
  }

  if (context?.email) {
    const localPart = context.email.split("@")[0]?.toLowerCase() || "";
    if (localPart.length >= 3 && lower.includes(localPart)) {
      return {
        valid: false,
        error: "La contraseña no puede contener tu dirección de correo electrónico.",
      };
    }
  }

  if (context?.name) {
    const cleanName = context.name.trim().toLowerCase();
    if (cleanName.length >= 3 && lower.includes(cleanName)) {
      return {
        valid: false,
        error: "La contraseña no puede contener tu nombre.",
      };
    }
  }

  if (context?.lastName) {
    const cleanLast = context.lastName.trim().toLowerCase();
    if (cleanLast.length >= 3 && lower.includes(cleanLast)) {
      return {
        valid: false,
        error: "La contraseña no puede contener tu apellido.",
      };
    }
  }

  return { valid: true };
}

export const TYPO_DOMAIN_SUGGESTIONS: Record<string, string> = {
  "gmial.com": "gmail.com",
  "gmal.com": "gmail.com",
  "gamil.com": "gmail.com",
  "gnail.com": "gmail.com",
  "gmail.co": "gmail.com",
  "gmail.con": "gmail.com",
  "gmail.cm": "gmail.com",
  "gmail.om": "gmail.com",
  "hotmial.com": "hotmail.com",
  "hotmal.com": "hotmail.com",
  "hotmail.con": "hotmail.com",
  "hotmail.co": "hotmail.com",
  "outlok.com": "outlook.com",
  "outllok.com": "outlook.com",
  "outlook.con": "outlook.com",
  "yaho.com": "yahoo.com",
  "yahoo.con": "yahoo.com",
  "icloud.con": "icloud.com",
  "live.con": "live.com",
  "protonmial.com": "protonmail.com",
};

export const RESERVED_BOGUS_DOMAINS = new Set([
  "example.com",
  "example.org",
  "example.net",
  "test.com",
  "test.org",
  "test.net",
  "fake.com",
  "fake.org",
  "fake.net",
  "asdf.com",
  "qwerty.com",
  "none.com",
  "null.com",
  "noemail.com",
  "domain.com",
  "localhost.localdomain",
  "invalid.com",
]);

export const RESERVED_BOGUS_TLDS = new Set([
  "local",
  "localhost",
  "test",
  "example",
  "invalid",
  "lan",
  "internal",
  "home",
  "corp",
  "localdomain",
]);

const LOCAL_PART_ASCII_REGEX = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
const DOMAIN_ASCII_REGEX = /^[a-z0-9.-]+$/;
const TLD_REGEX = /^[a-z]{2,24}$/;

export function validateEmailFormatStrict(raw: string): {
  valid: boolean;
  email: string;
  domain: string;
  error?: string;
  suggestion?: string;
} {
  if (!raw || typeof raw !== "string") {
    return { valid: false, email: "", domain: "", error: "Correo electrónico obligatorio." };
  }

  // Strip angle brackets if formatted as "Name <user@domain.com>"
  const cleanedControl = raw.replace(/[\r\n\x00-\x1F\x7F]+/g, "").trim();
  const bracketMatch = cleanedControl.match(/<([^>]+)>/);
  const candidate = (bracketMatch ? bracketMatch[1] : cleanedControl)
    .replace(/[<>]/g, "")
    .replace(/[,;]+$/, "")
    .trim()
    .toLowerCase();

  if (!candidate || candidate.length > 254) {
    return {
      valid: false,
      email: candidate,
      domain: "",
      error: "La dirección de correo electrónico no tiene una longitud válida.",
    };
  }

  if (/\s/.test(candidate)) {
    return {
      valid: false,
      email: candidate,
      domain: "",
      error: "El correo electrónico no puede contener espacios.",
    };
  }

  const parts = candidate.split("@");
  if (parts.length !== 2) {
    return {
      valid: false,
      email: candidate,
      domain: "",
      error: "Formato de correo inválido (debe incluir exactamente un @).",
    };
  }

  const [localPart, domain] = parts;
  if (!localPart || localPart.length < 1 || localPart.length > 64) {
    return {
      valid: false,
      email: candidate,
      domain: domain || "",
      error: "La parte local del correo electrónico es inválida.",
    };
  }

  if (
    localPart.startsWith(".") ||
    localPart.endsWith(".") ||
    localPart.includes("..") ||
    !LOCAL_PART_ASCII_REGEX.test(localPart)
  ) {
    return {
      valid: false,
      email: candidate,
      domain: domain || "",
      error: "El correo contiene caracteres o puntos inválidos antes del @.",
    };
  }

  if (!domain || domain.length < 4 || domain.length > 253) {
    return {
      valid: false,
      email: candidate,
      domain: domain || "",
      error: "El dominio del correo electrónico no es válido.",
    };
  }

  if (
    domain.startsWith(".") ||
    domain.endsWith(".") ||
    domain.startsWith("-") ||
    domain.endsWith("-") ||
    domain.includes("..") ||
    !DOMAIN_ASCII_REGEX.test(domain)
  ) {
    return {
      valid: false,
      email: candidate,
      domain,
      error: "El dominio del correo electrónico tiene un formato inválido.",
    };
  }

  if (/^\[?\d{1,3}(\.\d{1,3}){3}\]?$/.test(domain)) {
    return {
      valid: false,
      email: candidate,
      domain,
      error: "No se permiten direcciones IP como dominio de correo.",
    };
  }

  const labels = domain.split(".");
  if (labels.length < 2) {
    return {
      valid: false,
      email: candidate,
      domain,
      error: "El dominio del correo debe incluir una extensión válida (ej. .com).",
    };
  }

  for (const label of labels) {
    if (!label || label.length > 63 || label.startsWith("-") || label.endsWith("-")) {
      return {
        valid: false,
        email: candidate,
        domain,
        error: "El dominio del correo contiene etiquetas inválidas.",
      };
    }
  }

  const tld = labels[labels.length - 1] || "";
  if (!TLD_REGEX.test(tld)) {
    return {
      valid: false,
      email: candidate,
      domain,
      error: "La extensión del dominio del correo no es válida.",
    };
  }

  if (RESERVED_BOGUS_TLDS.has(tld) || RESERVED_BOGUS_DOMAINS.has(domain)) {
    return {
      valid: false,
      email: candidate,
      domain,
      error: `No se permiten correos ficticios o de prueba (${domain}). Usa un correo real.`,
    };
  }

  const suggestion = TYPO_DOMAIN_SUGGESTIONS[domain];
  if (suggestion) {
    return {
      valid: false,
      email: candidate,
      domain,
      suggestion: `${localPart}@${suggestion}`,
      error: `El dominio '${domain}' parece un error de escritura. ¿Quisiste decir ${localPart}@${suggestion}?`,
    };
  }

  return { valid: true, email: candidate, domain };
}

export function validateSafeRedirect(
  target: string | null | undefined,
  fallback = "/mail"
): string {
  if (!target || typeof target !== "string") return fallback;
  const trimmed = target.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    /[\r\n\x00-\x1F\x7F]/.test(trimmed) ||
    trimmed.startsWith("/auth/")
  ) {
    return fallback;
  }
  return trimmed;
}
