import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/api-guard";
import { getTenantId } from "@/lib/tenancy";
import { issueScimToken } from "@/lib/scim";
import { logSecurityEvent } from "@/lib/security-events";

export const dynamic = "force-dynamic";

async function effectiveTenantId(session: { user: { tenantId?: string | null } }) {
  const tenantId = getTenantId(session);
  if (tenantId) return tenantId;
  const fallback = await prisma.tenant.findFirst({ orderBy: { createdAt: "asc" } });
  return fallback?.id ?? null;
}

/**
 * POST /api/auth/saml/scim/token
 * Mint a new per-workspace SCIM bearer token (returned once, stored hashed).
 */
export async function POST(req: Request) {
  const { session, response } = await requirePermission("update", "settings", req);
  if (response) return response;
  const tenantId = await effectiveTenantId(session!);
  if (!tenantId) return NextResponse.json({ error: "No tenant context" }, { status: 400 });

  const existing = await prisma.ssoConnection.findUnique({ where: { tenantId } });
  if (!existing) {
    return NextResponse.json({ error: "No SSO connection configured" }, { status: 404 });
  }

  const issued = issueScimToken();
  const conn = await prisma.ssoConnection.update({
    where: { tenantId },
    data: {
      scimEnabled: true,
      scimTokenHash: issued.hash,
      scimTokenHint: issued.hint,
      scimUpdatedAt: new Date(),
    },
    select: { scimUpdatedAt: true },
  });
  await logSecurityEvent({
    userId: session!.user.id,
    type: "SCIM_TOKEN_ROTATED",
    req,
    metadata: { hint: issued.hint, rotated: Boolean(existing.scimTokenHash) },
    tenantId,
  });
  return NextResponse.json(
    {
      token: issued.token,
      hint: issued.hint,
      scimEnabled: true,
      scimUpdatedAt: conn.scimUpdatedAt?.toISOString() ?? null,
      endpointPath: "/api/scim/v2",
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * DELETE /api/auth/saml/scim/token
 * Disable SCIM provisioning and invalidate the stored bearer token.
 */
export async function DELETE(req: Request) {
  const { session, response } = await requirePermission("update", "settings", req);
  if (response) return response;
  const tenantId = await effectiveTenantId(session!);
  if (!tenantId) return NextResponse.json({ error: "No tenant context" }, { status: 400 });

  const existing = await prisma.ssoConnection.findUnique({ where: { tenantId } });
  if (!existing) {
    return NextResponse.json({ error: "No SSO connection configured" }, { status: 404 });
  }

  const conn = await prisma.ssoConnection.update({
    where: { tenantId },
    data: {
      scimEnabled: false,
      scimTokenHash: null,
      scimTokenHint: null,
      scimUpdatedAt: new Date(),
    },
    select: { scimUpdatedAt: true },
  });
  await logSecurityEvent({
    userId: session!.user.id,
    type: "SCIM_TOKEN_REVOKED",
    req,
    metadata: { hint: existing.scimTokenHint ?? null },
    tenantId,
  });
  return NextResponse.json({
    scimEnabled: false,
    scimUpdatedAt: conn.scimUpdatedAt?.toISOString() ?? null,
  });
}
