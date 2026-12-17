/**
 * Recent enterprise SSO addresses, cached in this browser only.
 *
 * The login form displays the domain (the part that identifies the IdP) but
 * retains the full work email so a chip can fill the field in one click. The
 * cache is deliberately local: it is a convenience for returning visitors and
 * is never sent to the server.
 */
export const RECENT_SSO_DOMAINS_KEY = "next-dashboard:recent-sso-domains";
export const MAX_RECENT_SSO_DOMAINS = 3;

export interface RecentSsoDomain {
  email: string;
  domain: string;
}

/** The small subset of the Storage API this module needs. */
export interface RecentSsoStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function browserStorage(): RecentSsoStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    // Storage can be blocked by private browsing or browser permissions.
    return null;
  }
}

/** Extract and normalize the domain from a work email, or null if malformed. */
export function ssoDomainFromEmail(email: string): string | null {
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0 || at === trimmed.length - 1) return null;

  const domain = trimmed.slice(at + 1);
  if (domain.length > 253) return null;
  const hostname =
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
  return hostname.test(domain) ? domain : null;
}

/** Read valid, de-duplicated recent addresses, newest first. */
export function readRecentSsoDomains(
  storage: RecentSsoStorage | null = browserStorage(),
): RecentSsoDomain[] {
  if (!storage) return [];

  try {
    const raw = storage.getItem(RECENT_SSO_DOMAINS_KEY);
    if (!raw) return [];

    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const seen = new Set<string>();
    const recent: RecentSsoDomain[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const value = entry as { email?: unknown };
      if (typeof value.email !== "string") continue;

      const email = value.email.trim();
      const domain = ssoDomainFromEmail(email);
      if (!domain || seen.has(domain)) continue;

      seen.add(domain);
      recent.push({ email, domain });
      if (recent.length >= MAX_RECENT_SSO_DOMAINS) break;
    }
    return recent;
  } catch {
    // Corrupt JSON or blocked storage should never break the login form.
    return [];
  }
}

/** Remember an address after a successful SSO handoff and return the new list. */
export function rememberSsoDomain(
  email: string,
  storage: RecentSsoStorage | null = browserStorage(),
): RecentSsoDomain[] {
  const trimmed = email.trim();
  const domain = ssoDomainFromEmail(trimmed);
  if (!domain) return readRecentSsoDomains(storage);
  if (!storage) return [];

  const next = [
    { email: trimmed, domain },
    ...readRecentSsoDomains(storage).filter((entry) => entry.domain !== domain),
  ].slice(0, MAX_RECENT_SSO_DOMAINS);

  if (storage) {
    try {
      storage.setItem(RECENT_SSO_DOMAINS_KEY, JSON.stringify(next));
    } catch {
      // A full or blocked localStorage should not block the SSO redirect.
    }
  }
  return next;
}
