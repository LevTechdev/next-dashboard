/**
 * Shared group-name → app-role mapping for SCIM Groups and SAML group claims.
 *
 * A group named after a role (case-insensitive) — or prefixed with
 * `role:`, e.g. `role:admin` — maps its members to that role. This is the
 * single convention used by both SCIM provisioning and SAML assertion role
 * claims so the two provisioning paths cannot drift apart.
 */

export const ROLE_RANK: Record<string, number> = {
  ADMIN: 4,
  MANAGER: 3,
  STAFF: 2,
  CLIENT: 1,
};

const ROLE_ALIASES: Record<string, string> = {
  ADMIN: "ADMIN",
  MANAGER: "MANAGER",
  STAFF: "STAFF",
  CLIENT: "CLIENT",
};

/** Map one group/claim name to a canonical app role, or null when unmapped. */
export function roleForGroupName(name: string): string | null {
  const normalized = name
    .trim()
    .toLowerCase()
    .replace(/^role\s*[:/_-]\s*/, "");
  return ROLE_ALIASES[normalized.toUpperCase()] ?? null;
}

/** Pick the highest-privilege role from a set of names (ADMIN > MANAGER > STAFF > CLIENT). */
export function highestRoleFromGroupNames(names: string[]): string | null {
  const mapped = names.map(roleForGroupName).filter((role): role is string => Boolean(role));
  if (mapped.length === 0) return null;
  return mapped.sort((a, b) => (ROLE_RANK[b] ?? 0) - (ROLE_RANK[a] ?? 0))[0];
}

export function isPrivilegedRole(role: string): boolean {
  return role === "ADMIN" || role === "MANAGER";
}
