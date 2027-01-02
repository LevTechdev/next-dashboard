import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { logSecurityEvent } from "@/lib/security-events";
import {
  applyUserPatchOps,
  authenticateScim,
  deactivateScimUser,
  revokeScimSessions,
  scimActiveFromBody,
  scimEmailFromBody,
  scimError,
  scimExternalIdFromBody,
  scimNameFromBody,
  scimResponse,
  scimUnauthorized,
  toScimUser,
} from "@/lib/scim";

export const dynamic = "force-dynamic";

const userSelect = {
  id: true,
  name: true,
  email: true,
  isActive: true,
  scimExternalId: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.UserSelect;

interface RouteContext {
  params: Promise<{ id: string }>;
}

/** GET /api/scim/v2/Users/:id */
export async function GET(req: Request, { params }: RouteContext) {
  const conn = await authenticateScim(req);
  if (!conn) return scimUnauthorized();
  const { id } = await params;
  const user = await prisma.user.findFirst({
    where: { id, tenantId: conn.tenantId },
    select: userSelect,
  });
  if (!user) return scimError(404, "User not found");
  return scimResponse(toScimUser(user));
}

/** PUT /api/scim/v2/Users/:id — full replace from the IdP. */
export async function PUT(req: Request, { params }: RouteContext) {
  const conn = await authenticateScim(req);
  if (!conn) return scimUnauthorized();
  const { id } = await params;
  const existing = await prisma.user.findFirst({
    where: { id, tenantId: conn.tenantId },
    select: { id: true, email: true, isActive: true, scimExternalId: true },
  });
  if (!existing) return scimError(404, "User not found");

  const body = await req.json().catch(() => null);
  const email = scimEmailFromBody(body);
  if (!email) return scimError(400, "userName must be a valid email address", "invalidValue");
  if (email !== existing.email) {
    const collision = await prisma.user.findFirst({
      where: { email, id: { not: id } },
      select: { id: true },
    });
    if (collision) return scimError(409, "A user with this userName already exists", "uniqueness");
  }
  const externalId = scimExternalIdFromBody(body);
  if (externalId && externalId !== existing.scimExternalId) {
    const conflict = await prisma.user.findFirst({
      where: { tenantId: conn.tenantId, scimExternalId: externalId, id: { not: id } },
      select: { id: true },
    });
    if (conflict) {
      return scimError(409, "A user with this externalId already exists", "uniqueness");
    }
  }
  const active = scimActiveFromBody(body);
  const user = await prisma.user.update({
    where: { id },
    data: {
      name: scimNameFromBody(body, email),
      email,
      isActive: active,
      scimExternalId: externalId,
    },
    select: userSelect,
  });
  if (!active && existing.isActive) await revokeScimSessions(id);
  await logSecurityEvent({
    userId: id,
    type: "SCIM_USER_UPDATED",
    req,
    metadata: { via: "scim", connectionId: conn.id, active, replaced: true },
    tenantId: conn.tenantId,
  });
  return scimResponse(toScimUser(user));
}

/** PATCH /api/scim/v2/Users/:id — active/name/userName changes from the IdP. */
export async function PATCH(req: Request, { params }: RouteContext) {
  const conn = await authenticateScim(req);
  if (!conn) return scimUnauthorized();
  const { id } = await params;
  const existing = await prisma.user.findFirst({
    where: { id, tenantId: conn.tenantId },
    select: { id: true, name: true, email: true, isActive: true, scimExternalId: true },
  });
  if (!existing) return scimError(404, "User not found");

  const body = await req.json().catch(() => null);
  const parsed = applyUserPatchOps(body, existing);
  if (!parsed.data) {
    return scimError(400, parsed.error ?? "Invalid PATCH request", "invalidValue");
  }
  if (parsed.data.email !== existing.email) {
    const collision = await prisma.user.findFirst({
      where: { email: parsed.data.email, id: { not: id } },
      select: { id: true },
    });
    if (collision) return scimError(409, "A user with this userName already exists", "uniqueness");
  }
  if (parsed.data.scimExternalId && parsed.data.scimExternalId !== existing.scimExternalId) {
    const conflict = await prisma.user.findFirst({
      where: {
        tenantId: conn.tenantId,
        scimExternalId: parsed.data.scimExternalId,
        id: { not: id },
      },
      select: { id: true },
    });
    if (conflict) {
      return scimError(409, "A user with this externalId already exists", "uniqueness");
    }
  }
  const user = await prisma.user.update({
    where: { id },
    data: {
      name: parsed.data.name,
      email: parsed.data.email,
      isActive: parsed.data.isActive,
      scimExternalId: parsed.data.scimExternalId,
    },
    select: userSelect,
  });
  if (!parsed.data.isActive && existing.isActive) await revokeScimSessions(id);
  await logSecurityEvent({
    userId: id,
    type: "SCIM_USER_UPDATED",
    req,
    metadata: { via: "scim", connectionId: conn.id, active: parsed.data.isActive },
    tenantId: conn.tenantId,
  });
  return scimResponse(toScimUser(user));
}

/** DELETE /api/scim/v2/Users/:id — deprovision (soft-deactivate + revoke sessions). */
export async function DELETE(req: Request, { params }: RouteContext) {
  const conn = await authenticateScim(req);
  if (!conn) return scimUnauthorized();
  const { id } = await params;
  const existing = await prisma.user.findFirst({
    where: { id, tenantId: conn.tenantId },
    select: { id: true, email: true },
  });
  if (!existing) return scimError(404, "User not found");

  await deactivateScimUser(id);
  await logSecurityEvent({
    userId: id,
    type: "SCIM_USER_DEPROVISIONED",
    req,
    metadata: { via: "scim", connectionId: conn.id, email: existing.email ?? null },
    tenantId: conn.tenantId,
  });
  const groups = await prisma.scimGroup.findMany({
    where: { tenantId: conn.tenantId, memberIds: { has: id } },
    select: { id: true, memberIds: true },
  });
  for (const group of groups) {
    await prisma.scimGroup.update({
      where: { id: group.id },
      data: { memberIds: group.memberIds.filter((memberId) => memberId !== id) },
    });
  }
  return new NextResponse(null, { status: 204 });
}
