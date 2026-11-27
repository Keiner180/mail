import dns from "node:dns/promises";
import { validateEmailFormatStrict } from "./validators";

export const DISPOSABLE_DOMAINS = new Set<string>([
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
  "mailinator.com",
  "guerrillamail.com",
  "guerrillamail.net",
  "guerrillamail.org",
  "guerrillamail.biz",
  "guerrillamail.de",
  "guerrillamailblock.com",
  "sharklasers.com",
  "grr.la",
  "10minutemail.com",
  "10minutemail.net",
  "temp-mail.org",
  "tempmail.com",
  "tempmail.net",
  "tempmailo.com",
  "throwawaymail.com",
  "trashmail.com",
  "trashmail.net",
  "trashmail.me",
  "dispostable.com",
  "maildrop.cc",
  "getnada.com",
  "nada.email",
  "mohmal.com",
  "fakeinbox.com",
  "mintemail.com",
  "mailnesia.com",
  "mytemp.email",
  "emailondeck.com",
  "burnermail.io",
  "mailcatch.com",
  "getairmail.com",
  "tempail.com",
  "tempr.email",
  "discard.email",
  "spambog.com",
  "spamgourmet.com",
  "crazymailing.com",
  "inboxbear.com",
  "harakirimail.com",
  "mailsac.com",
  "moakt.com",
  "mailtemp.info",
  "dropmail.me",
  "tempinbox.com",
  "tempinbox.co.uk",
  "jetable.org",
  "instant-mail.de",
  "wegwerfmail.de",
  "mailexpire.com",
  "mailnull.com",
  "spam4.me",
  "1secmail.com",
  "1secmail.org",
  "1secmail.net",
  "mail.tm",
  "emailfake.com",
  "generator.email",
  "inboxkitten.com",
  "tmail.ws",
  "luxusmail.org",
  "cmail.club",
  "pokemail.net",
  "spam.la",
  "fakemail.net",
  "fake-mail.net",
  "binkmail.com",
  "bobmail.info",
  "chammy.info",
  "devnullmail.com",
  "dodgit.com",
  "e4ward.com",
  "gishpuppy.com",
  "incognitomail.org",
  "klzlk.com",
  "meltmail.com",
  "nobulk.com",
  "noclickemail.com",
  "nowmymail.com",
  "objectmail.com",
  "onewaymail.com",
  "pookmail.com",
  "proxymail.eu",
  "reallymymail.com",
  "recode.me",
  "safe-mail.net",
  "selfdestructingmail.com",
  "shiftmail.com",
  "skeefmail.com",
  "slopsbox.com",
  "snakemail.com",
  "sneakemail.com",
  "spamavert.com",
  "spambox.us",
  "spamcannon.com",
  "spamcon.org",
  "spamcowboy.com",
  "spamday.com",
  "spamex.com",
  "spamfree24.org",
  "spamherelots.com",
  "spamhole.com",
  "spamify.com",
  "spaminator.de",
  "spamkill.info",
  "spaml.com",
  "spammotel.com",
  "spamobox.com",
  "spamspot.com",
  "supergreatmail.com",
  "suremail.info",
  "teleworm.us",
  "tempalias.com",
  "tempemail.biz",
  "tempemail.com",
  "tempemail.net",
  "tempmail2.com",
  "tempmaildemo.com",
  "tempmailer.com",
  "tempomail.fr",
  "temporarily.de",
  "temporaryemail.net",
  "temporaryinbox.com",
  "tmailinator.com",
  "trash-mail.at",
  "trash-mail.com",
  "trash-mail.de",
  "trashemail.de",
  "trashymail.com",
  "twinmail.de",
  "upliftnow.com",
  "venompen.com",
  "veryrealemail.com",
  "whyspam.me",
  "willselfdestruct.com",
  "wronghead.com",
  "xagloo.com",
  "xemaps.com",
  "xmaily.com",
  "xoxy.net",
  "yep.it",
  "zippymail.info",
  "zoemail.org",
]);

export function isDisposableDomain(domain: string): boolean {
  const normalized = domain.toLowerCase().trim();
  if (DISPOSABLE_DOMAINS.has(normalized)) return true;

  // Check parent domains for subdomain disposable aliases (e.g., foo.yopmail.com)
  const parts = normalized.split(".");
  for (let i = 1; i < parts.length - 1; i++) {
    const parent = parts.slice(i).join(".");
    if (DISPOSABLE_DOMAINS.has(parent)) return true;
  }
  return false;
}

interface MxCacheEntry {
  ok: boolean;
  reason?: string;
  expiresAt: number;
}

const MX_CACHE_TTL_MS = 10 * 60 * 1000;
const MX_CACHE_MAX_SIZE = 2000;
const MX_TIMEOUT_MS = 4000;
const mxCache = new Map<string, MxCacheEntry>();

function isValidMxExchange(exchange: string): boolean {
  const clean = exchange.trim().toLowerCase();
  if (!clean || clean === "." || clean === "localhost") return false;
  if (clean.startsWith("127.") || clean === "0.0.0.0") return false;
  return true;
}

export async function verifyDomainMx(
  domain: string
): Promise<{ ok: boolean; reason?: string }> {
  const normalized = domain.toLowerCase().trim();
  const now = Date.now();
  const cached = mxCache.get(normalized);
  if (cached && cached.expiresAt > now) {
    return { ok: cached.ok, reason: cached.reason };
  }

  let result: { ok: boolean; reason?: string };

  try {
    const records = await Promise.race([
      dns.resolveMx(normalized),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("DNS_TIMEOUT")), MX_TIMEOUT_MS)
      ),
    ]);

    const hasValidMx = Array.isArray(records) && records.some((r) => isValidMxExchange(r.exchange));
    if (hasValidMx) {
      result = { ok: true };
    } else {
      result = {
        ok: false,
        reason: "El dominio de correo no existe o no puede recibir correos electrónicos.",
      };
    }
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    const message = err instanceof Error ? err.message : "";
    if (code === "ENOTFOUND" || code === "ENODATA" || code === "NXDOMAIN") {
      result = {
        ok: false,
        reason: "El dominio de correo no existe o no puede recibir correos electrónicos.",
      };
    } else if (message === "DNS_TIMEOUT" || code === "ETIMEOUT" || code === "EAI_AGAIN") {
      result = {
        ok: false,
        reason:
          "No se pudo verificar el servidor de correo del dominio. Verifica que el correo sea real e intenta nuevamente.",
      };
    } else {
      result = {
        ok: false,
        reason:
          "No se pudo verificar el servidor de correo del dominio. Verifica que el correo sea real e intenta nuevamente.",
      };
    }
  }

  if (mxCache.size >= MX_CACHE_MAX_SIZE) {
    const firstKey = mxCache.keys().next().value;
    if (firstKey) mxCache.delete(firstKey);
  }
  mxCache.set(normalized, { ...result, expiresAt: now + MX_CACHE_TTL_MS });

  return result;
}

export interface ValidateEmailOptions {
  blockDisposable?: boolean;
  checkMx?: boolean;
}

export async function validateRealEmail(
  raw: string,
  options: ValidateEmailOptions = {}
): Promise<{
  valid: boolean;
  email: string;
  domain: string;
  error?: string;
  suggestion?: string;
}> {
  const { blockDisposable = true, checkMx = true } = options;

  const format = validateEmailFormatStrict(raw);
  if (!format.valid) {
    return format;
  }

  if (blockDisposable && isDisposableDomain(format.domain)) {
    return {
      valid: false,
      email: format.email,
      domain: format.domain,
      error: `No se permiten correos temporales o desechables (${format.domain}). Usa un correo real.`,
    };
  }

  if (checkMx) {
    const mx = await verifyDomainMx(format.domain);
    if (!mx.ok) {
      return {
        valid: false,
        email: format.email,
        domain: format.domain,
        error: mx.reason || "El dominio de correo no tiene servidores de correo válidos.",
      };
    }
  }

  return { valid: true, email: format.email, domain: format.domain };
}

export async function validateRealEmailList(
  emails: string[],
  options: ValidateEmailOptions = {}
): Promise<{
  valid: boolean;
  emails: string[];
  invalidEmail?: string;
  error?: string;
}> {
  if (!Array.isArray(emails) || emails.length === 0) {
    return { valid: true, emails: [] };
  }

  const rawTokens: string[] = [];
  for (const item of emails) {
    if (!item || typeof item !== "string") continue;
    for (const token of item.split(/[,;]+/)) {
      const trimmed = token.trim();
      if (trimmed) rawTokens.push(trimmed);
    }
  }

  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const token of rawTokens) {
    const format = validateEmailFormatStrict(token);
    if (!format.valid) {
      return {
        valid: false,
        emails: [],
        invalidEmail: format.email || token,
        error: format.error,
      };
    }
    if (!seen.has(format.email)) {
      seen.add(format.email);
      candidates.push(format.email);
    }
  }

  const results = await Promise.all(
    candidates.map((email) => validateRealEmail(email, options))
  );

  for (const res of results) {
    if (!res.valid) {
      return {
        valid: false,
        emails: [],
        invalidEmail: res.email,
        error: res.error,
      };
    }
  }

  return { valid: true, emails: candidates };
}
