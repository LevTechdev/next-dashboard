import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/api-guard";
import { logSecurityEvent } from "@/lib/security-events";
import { getTenantId } from "@/lib/tenancy";
import { parseEmailDomains } from "@/lib/sso";
import { ssoDomainTxtRecord } from "@/lib/sso-domain-verification";

export const dynamic = "force-dynamic";

const stripPem = (cert: string) =>
  String(cert)
    .replace(/-----(BEGIN|END) CERTIFICATE-----/g, "")
    .replace(/\s+/g, "");

/**
 * Resolve the tenant the caller manages. Sessions normally carry a tenant
 * claim; legacy/single-tenant sessions (e.g. the seeded admin) don't, and are
 * treated as operating on the default workspace — the same semantic that
 * scripts/backfill-tenant.mjs applies when backfilling null-tenant rows.
 */
async function effectiveTenantId(session: { user: { tenantId?: string | null } }) {
  const tenantId = getTenantId(session);
  if (tenantId) return tenantId;
  const fallback = await prisma.tenant.findFirst({ orderBy: { createdAt: "asc" } });
  return fallback?.id ?? null;
}

/** Reject a domain already claimed by a different tenant's SSO connection. */
async function findDomainConflict(tenantId: string, domains: string[]) {
  if (domains.length === 0) return null;
  return prisma.ssoConnection.findFirst({
    where: { tenantId: { not: tenantId }, emailDomains: { hasSome: domains } },
    select: { id: true },
  });
}

const invalidDomainResponse = (invalid: string[]) =>
  NextResponse.json(
    { error: `Invalid email domain: ${invalid.join(", ")}`, code: "INVALID_EMAIL_DOMAIN" },
    { status: 400 },
  );

const domainConflictResponse = () =>
  NextResponse.json(
    { error: "Email domain is already used by another workspace", code: "EMAIL_DOMAIN_CONFLICT" },
    { status: 409 },
  );

function normalizeSloUrl(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { ok: false };
    return { ok: true, value: trimmed };
  } catch {
    return { ok: false };
  }
}

const invalidSloUrlResponse = () =>
  NextResponse.json(
    { error: "sloUrl must be a valid http(s) URL", code: "INVALID_SLO_URL" },
    { status: 400 },
  );

/** GET: the caller tenant's SSO connection (IdP cert redacted). ADMIN/AUDITOR. */
export async function GET(req: Request) {
  const { session, response } = await requirePermission("read", "settings", req);
  if (response) return response;
  const tenantId = await effectiveTenantId(session!);
  if (!tenantId) return NextResponse.json({ error: "No tenant context" }, { status: 400 });

  const conn = await prisma.ssoConnection.findUnique({ where: { tenantId } });
  if (!conn) return NextResponse.json(null);

  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  const emailDomains = conn.emailDomains ?? [];
  const verifiedEmailDomains = (conn.verifiedEmailDomains ?? []).filter((domain) =>
    emailDomains.includes(domain),
  );
  const verifications = emailDomains.map((domain) => {
    const record = ssoDomainTxtRecord(conn.id, domain);
    return {
      domain,
      verified: verifiedEmailDomains.includes(domain),
      recordName: record.recordName,
      recordValue: record.recordValue,
    };
  });

  return NextResponse.json({
    id: conn.id,
    name: conn.name,
    entryPoint: conn.entryPoint,
    spIssuer: conn.spIssuer,
    emailDomains,
    verifiedEmailDomains,
    enforceSso: Boolean(conn.enforceSso),
    sloUrl: conn.sloUrl ?? null,
    verifications,
    enabled: conn.enabled,
    scimEnabled: Boolean(conn.scimEnabled),
    scimTokenConfigured: Boolean(conn.scimTokenHash),
    scimTokenHint: conn.scimTokenHint ?? null,
    scimUpdatedAt: conn.scimUpdatedAt?.toISOString() ?? null,
    idpCertConfigured: Boolean(conn.idpCert),
    tenantSlug: tenant?.slug ?? null,
  });
}

/**
 * POST: create/update the caller tenant's SSO connection. ADMIN only.
 * The IdP certificate is only required on first setup — when an existing
 * connection is updated without a new certificate, the stored one is kept
 * (so admins can fix entryPoint/name without re-pasting the cert).
 */
export async function POST(req: Request) {
  const { session, response } = await requirePermission("update", "settings", req);
  if (response) return response;
  const tenantId = await effectiveTenantId(session!);
  if (!tenantId) return NextResponse.json({ error: "No tenant context" }, { status: 400 });

  const body = await req.json();
  const { name, entryPoint, idpCert, spIssuer, emailDomains: rawEmailDomains } = body;
  if (!name || !entryPoint) {
    return NextResponse.json({ error: "name and entryPoint are required" }, { status: 400 });
  }

  const rawDomains =
    rawEmailDomains !== undefined
      ? rawEmailDomains
      : body.emailDomain !== undefined
        ? [body.emailDomain]
        : [];
  const { domains: emailDomains, invalid } = parseEmailDomains(rawDomains);
  if (invalid.length > 0) return invalidDomainResponse(invalid);
  if (await findDomainConflict(tenantId, emailDomains)) return domainConflictResponse();

  const existing = await prisma.ssoConnection.findUnique({ where: { tenantId } });

  let cert = idpCert ? stripPem(idpCert) : "";
  if (!cert) {
    // Preserve the existing certificate on update when none is provided.
    cert = existing?.idpCert ?? "";
    if (!cert) {
      return NextResponse.json({ error: "idpCert is required on first setup" }, { status: 400 });
    }
  }

  // Verification survives an edit only for domains that remain configured.
  const previousVerified = existing?.verifiedEmailDomains ?? [];
  const verifiedEmailDomains = emailDomains.filter((domain) => previousVerified.includes(domain));

  const parsedSlo = normalizeSloUrl(body.sloUrl);
  if (!parsedSlo.ok) return invalidSloUrlResponse();
  const sloUrl = body.sloUrl !== undefined ? parsedSlo.value : (existing?.sloUrl ?? null);

  const data = {
    name: String(name),
    entryPoint: String(entryPoint),
    idpCert: cert,
    spIssuer: spIssuer ? String(spIssuer) : "next-dashboard",
    emailDomains,
    verifiedEmailDomains,
    enforceSso:
      typeof body.enforceSso === "boolean" ? body.enforceSso : (existing?.enforceSso ?? false),
    sloUrl,
    enabled: body.enabled ?? true,
  };

  const conn = await prisma.ssoConnection.upsert({
    where: { tenantId },
    update: data,
    create: { tenantId, ...data },
  });
  return NextResponse.json({
    id: conn.id,
    name: conn.name,
    enabled: conn.enabled,
    emailDomains: conn.emailDomains ?? emailDomains,
    verifiedEmailDomains: conn.verifiedEmailDomains ?? verifiedEmailDomains,
    enforceSso: conn.enforceSso ?? data.enforceSso,
    sloUrl: conn.sloUrl ?? sloUrl,
  });
}

/** PATCH: partial update (e.g. enable/disable toggle). ADMIN only. */
export async function PATCH(req: Request) {
  const { session, response } = await requirePermission("update", "settings", req);
  if (response) return response;
  const tenantId = await effectiveTenantId(session!);
  if (!tenantId) return NextResponse.json({ error: "No tenant context" }, { status: 400 });

  const existing = await prisma.ssoConnection.findUnique({ where: { tenantId } });
  if (!existing) {
    return NextResponse.json({ error: "No SSO connection configured" }, { status: 404 });
  }

  const body = await req.json();
  const data: {
    name?: string;
    entryPoint?: string;
    spIssuer?: string;
    emailDomains?: string[];
    verifiedEmailDomains?: string[];
    enforceSso?: boolean;
    sloUrl?: string | null;
    enabled?: boolean;
  } = {};
  if (typeof body.name === "string" && body.name.trim()) data.name = body.name.trim();
  if (typeof body.entryPoint === "string" && body.entryPoint.trim())
    data.entryPoint = body.entryPoint.trim();
  if (typeof body.spIssuer === "string") data.spIssuer = body.spIssuer.trim() || "next-dashboard";
  if (body.emailDomains !== undefined || body.emailDomain !== undefined) {
    const rawDomains = body.emailDomains !== undefined ? body.emailDomains : [body.emailDomain];
    const { domains, invalid } = parseEmailDomains(rawDomains);
    if (invalid.length > 0) return invalidDomainResponse(invalid);
    if (await findDomainConflict(tenantId, domains)) return domainConflictResponse();
    data.emailDomains = domains;
    const existingVerified = existing.verifiedEmailDomains ?? [];
    data.verifiedEmailDomains = domains.filter((domain) => existingVerified.includes(domain));
  }
  if (typeof body.enforceSso === "boolean") data.enforceSso = body.enforceSso;
  if (body.sloUrl !== undefined) {
    const parsedSlo = normalizeSloUrl(body.sloUrl);
    if (!parsedSlo.ok) return invalidSloUrlResponse();
    data.sloUrl = parsedSlo.value;
  }
  if (typeof body.enabled === "boolean") data.enabled = body.enabled;

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  }

  const conn = await prisma.ssoConnection.update({ where: { tenantId }, data });
  return NextResponse.json({
    id: conn.id,
    name: conn.name,
    enabled: conn.enabled,
    emailDomains: conn.emailDomains ?? data.emailDomains ?? [],
    verifiedEmailDomains:
      conn.verifiedEmailDomains ?? data.verifiedEmailDomains ?? existing.verifiedEmailDomains ?? [],
    enforceSso: conn.enforceSso ?? data.enforceSso ?? existing.enforceSso ?? false,
    sloUrl: conn.sloUrl ?? data.sloUrl ?? existing.sloUrl ?? null,
  });
}

/** DELETE: remove the caller tenant's SSO connection (disables SSO). ADMIN only. */
export async function DELETE(req: Request) {
  const { session, response } = await requirePermission("update", "settings", req);
  if (response) return response;
  const tenantId = await effectiveTenantId(session!);
  if (!tenantId) return NextResponse.json({ error: "No tenant context" }, { status: 400 });

  const existing = await prisma.ssoConnection.findUnique({
    where: { tenantId },
    select: { name: true },
  });

  await prisma.ssoConnection.deleteMany({ where: { tenantId } });

  await logSecurityEvent({
    userId: session!.user.id,
    type: "SSO_CONNECTION_DELETED",
    req,
    metadata: { name: existing?.name ?? null },
    tenantId,
  });

  return NextResponse.json({ deleted: true });
}
