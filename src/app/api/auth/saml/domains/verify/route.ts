import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/api-guard";
import { getTenantId } from "@/lib/tenancy";
import { logSecurityEvent } from "@/lib/security-events";
import { parseEmailDomains } from "@/lib/sso";
import { verifySsoDomainOwnership } from "@/lib/sso-domain-verification";

export const dynamic = "force-dynamic";

async function effectiveTenantId(session: { user: { tenantId?: string | null } }) {
  const tenantId = getTenantId(session);
  if (tenantId) return tenantId;
  const fallback = await prisma.tenant.findFirst({ orderBy: { createdAt: "asc" } });
  return fallback?.id ?? null;
}

/**
 * POST /api/auth/saml/domains/verify { domain }
 * Admin action: look up the domain's TXT record and mark it verified when it
 * matches the token derived from this connection and domain.
 */
export async function POST(req: Request) {
  const { session, response } = await requirePermission("update", "settings", req);
  if (response) return response;
  const tenantId = await effectiveTenantId(session!);
  if (!tenantId) return NextResponse.json({ error: "No tenant context" }, { status: 400 });

  const body = await req.json().catch(() => null);
  const { domains, invalid } = parseEmailDomains([body?.domain]);
  if (invalid.length > 0 || domains.length !== 1) {
    return NextResponse.json(
      { error: "Invalid email domain", code: "INVALID_EMAIL_DOMAIN" },
      { status: 400 },
    );
  }
  const domain = domains[0];

  const conn = await prisma.ssoConnection.findUnique({ where: { tenantId } });
  if (!conn) {
    return NextResponse.json({ error: "No SSO connection configured" }, { status: 404 });
  }
  if (!(conn.emailDomains ?? []).includes(domain)) {
    return NextResponse.json(
      { error: "Domain is not configured on this SSO connection", code: "DOMAIN_NOT_CONFIGURED" },
      { status: 400 },
    );
  }

  const alreadyVerified = (conn.verifiedEmailDomains ?? []).includes(domain);
  if (alreadyVerified) {
    return NextResponse.json({ domain, verified: true });
  }

  try {
    const result = await verifySsoDomainOwnership(conn.id, domain);
    if (!result.verified) {
      return NextResponse.json(
        {
          error: `TXT record ${result.record.recordName} was not found`,
          code: "DNS_TXT_NOT_FOUND",
          recordName: result.record.recordName,
          recordValue: result.record.recordValue,
        },
        { status: 400 },
      );
    }

    await prisma.ssoConnection.update({
      where: { tenantId },
      data: { verifiedEmailDomains: [...(conn.verifiedEmailDomains ?? []), domain] },
    });
    await logSecurityEvent({
      userId: session!.user.id,
      type: "SSO_DOMAIN_VERIFIED",
      req,
      metadata: { domain, connectionId: conn.id },
      tenantId,
    });
    return NextResponse.json({ domain, verified: true });
  } catch {
    return NextResponse.json(
      { error: "DNS lookup failed", code: "DNS_LOOKUP_FAILED" },
      { status: 502 },
    );
  }
}
