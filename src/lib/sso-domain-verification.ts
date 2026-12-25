import { createHash } from "node:crypto";
import { resolveTxt } from "node:dns/promises";

export const SSO_DOMAIN_TXT_OWNER = "_nextdashboard-sso";
export const SSO_DOMAIN_TXT_PREFIX = "nextdashboard-sso-verify=";

const FALLBACK_SALT = "next-dashboard-sso-domain-verification";

function normalizedDomain(domain: string): string {
  return domain.trim().toLowerCase();
}

/** Deterministic ownership token for one connection's email domain. */
export function ssoDomainVerificationToken(connectionId: string, domain: string): string {
  const salt = process.env.SSO_DOMAIN_VERIFY_SALT || process.env.JWT_SECRET || FALLBACK_SALT;
  return createHash("sha256")
    .update(`${salt}:${connectionId}:${normalizedDomain(domain)}`)
    .digest("hex")
    .slice(0, 32);
}

export interface SsoDomainTxtRecord {
  domain: string;
  recordName: string;
  recordValue: string;
}

/** DNS TXT record the admin publishes to prove ownership of the domain. */
export function ssoDomainTxtRecord(connectionId: string, domain: string): SsoDomainTxtRecord {
  const normalized = normalizedDomain(domain);
  return {
    domain: normalized,
    recordName: `${SSO_DOMAIN_TXT_OWNER}.${normalized}`,
    recordValue: `${SSO_DOMAIN_TXT_PREFIX}${ssoDomainVerificationToken(connectionId, normalized)}`,
  };
}

/** Resolve TXT records, treating missing names/records as an empty list. */
export async function resolveSsoDomainTxt(recordName: string): Promise<string[]> {
  try {
    const rows = await resolveTxt(recordName);
    return rows.map((chunks) => chunks.join("").trim()).filter(Boolean);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOTFOUND" || code === "ENODATA") return [];
    throw err;
  }
}

/** Check DNS for the expected TXT value and return the record that matched. */
export async function verifySsoDomainOwnership(
  connectionId: string,
  domain: string,
): Promise<{ verified: boolean; record: SsoDomainTxtRecord }> {
  const record = ssoDomainTxtRecord(connectionId, domain);
  const values = await resolveSsoDomainTxt(record.recordName);
  return { verified: values.some((value) => value === record.recordValue), record };
}
