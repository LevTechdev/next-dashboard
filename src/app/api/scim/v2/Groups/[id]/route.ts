import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { logSecurityEvent } from "@/lib/security-events";
import {
  applyGroupPatchOps,
  authenticateScim,
  maybeSyncScimRolesForGroup,
  parseMemberIds,
  scimError,
  scimResponse,
  scimUnauthorized,
  toScimGroup,
  validGroupMembers,
} from "@/lib/scim";

export const dynamic = "force-dynamic";

const groupSelect = {
  id: true,
  displayName: true,
  externalId: true,
  memberIds: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ScimGroupSelect;

interface RouteContext {
  params: Promise<{ id: string }>;
}

async function usersByIdFor(tenantId: string, memberIds: string[]) {
  if (memberIds.length === 0) return new Map<string, { name: string; email: string }>();
  const users = await prisma.user.findMany({
    where: { tenantId, id: { in: memberIds } },
    select: { id: true, name: true, email: true },
  });
  return new Map(users.map((user) => [user.id, { name: user.name, email: user.email }]));
}

/** GET /api/scim/v2/Groups/:id */
export async function GET(req: Request, { params }: RouteContext) {
  const conn = await authenticateScim(req);
  if (!conn) return scimUnauthorized();
  const { id } = await params;
  const group = await prisma.scimGroup.findFirst({
    where: { id, tenantId: conn.tenantId },
    select: groupSelect,
  });
  if (!group) return scimError(404, "Group not found");
  return scimResponse(toScimGroup(group, await usersByIdFor(conn.tenantId, group.memberIds)));
}

/** PUT /api/scim/v2/Groups/:id — full replace from the IdP. */
export async function PUT(req: Request, { params }: RouteContext) {
  const conn = await authenticateScim(req);
  if (!conn) return scimUnauthorized();
  const { id } = await params;
  const existing = await prisma.scimGroup.findFirst({
    where: { id, tenantId: conn.tenantId },
    select: groupSelect,
  });
  if (!existing) return scimError(404, "Group not found");

  const body = await req.json().catch(() => null);
  const record = (body ?? {}) as Record<string, unknown>;
  const displayName = typeof record.displayName === "string" ? record.displayName.trim() : "";
  if (!displayName) return scimError(400, "displayName is required", "invalidValue");
  const memberIds = parseMemberIds(record.members);
  if (!(await validGroupMembers(conn.tenantId, memberIds))) {
    return scimError(400, "One or more members do not belong to this workspace", "invalidValue");
  }
  const duplicate = await prisma.scimGroup.findFirst({
    where: { tenantId: conn.tenantId, displayName, id: { not: id } },
    select: { id: true },
  });
  if (duplicate)
    return scimError(409, "A group with this displayName already exists", "uniqueness");

  const group = await prisma.scimGroup.update({
    where: { id },
    data: {
      displayName,
      externalId:
        typeof record.externalId === "string" && record.externalId.trim()
          ? record.externalId.trim()
          : null,
      memberIds,
    },
    select: groupSelect,
  });
  await maybeSyncScimRolesForGroup(
    conn.tenantId,
    [existing.displayName, displayName],
    [...new Set([...existing.memberIds, ...memberIds])],
  );
  await logSecurityEvent({
    userId: null,
    type: "SCIM_GROUP_UPDATED",
    req,
    metadata: { via: "scim", connectionId: conn.id, groupId: id, displayName, replaced: true },
    tenantId: conn.tenantId,
  });
  return scimResponse(toScimGroup(group, await usersByIdFor(conn.tenantId, group.memberIds)));
}

/** PATCH /api/scim/v2/Groups/:id */
export async function PATCH(req: Request, { params }: RouteContext) {
  const conn = await authenticateScim(req);
  if (!conn) return scimUnauthorized();
  const { id } = await params;
  const existing = await prisma.scimGroup.findFirst({
    where: { id, tenantId: conn.tenantId },
    select: groupSelect,
  });
  if (!existing) return scimError(404, "Group not found");

  const body = await req.json().catch(() => null);
  const parsed = applyGroupPatchOps(body, existing);
  if (!parsed.data) {
    return scimError(400, parsed.error ?? "Invalid PATCH request", "invalidValue");
  }
  if (!(await validGroupMembers(conn.tenantId, parsed.data.memberIds))) {
    return scimError(400, "One or more members do not belong to this workspace", "invalidValue");
  }
  if (parsed.data.displayName !== existing.displayName) {
    const duplicate = await prisma.scimGroup.findFirst({
      where: { tenantId: conn.tenantId, displayName: parsed.data.displayName, id: { not: id } },
      select: { id: true },
    });
    if (duplicate)
      return scimError(409, "A group with this displayName already exists", "uniqueness");
  }

  const group = await prisma.scimGroup.update({
    where: { id },
    data: parsed.data,
    select: groupSelect,
  });
  await maybeSyncScimRolesForGroup(
    conn.tenantId,
    [existing.displayName, parsed.data.displayName],
    [...new Set([...existing.memberIds, ...parsed.data.memberIds])],
  );
  await logSecurityEvent({
    userId: null,
    type: "SCIM_GROUP_UPDATED",
    req,
    metadata: {
      via: "scim",
      connectionId: conn.id,
      groupId: id,
      displayName: parsed.data.displayName,
    },
    tenantId: conn.tenantId,
  });
  return scimResponse(toScimGroup(group, await usersByIdFor(conn.tenantId, group.memberIds)));
}

/** DELETE /api/scim/v2/Groups/:id */
export async function DELETE(req: Request, { params }: RouteContext) {
  const conn = await authenticateScim(req);
  if (!conn) return scimUnauthorized();
  const { id } = await params;
  const existing = await prisma.scimGroup.findFirst({
    where: { id, tenantId: conn.tenantId },
    select: { id: true, displayName: true, memberIds: true },
  });
  if (!existing) return scimError(404, "Group not found");
  await prisma.scimGroup.delete({ where: { id } });
  await maybeSyncScimRolesForGroup(conn.tenantId, [existing.displayName], existing.memberIds);
  await logSecurityEvent({
    userId: null,
    type: "SCIM_GROUP_DELETED",
    req,
    metadata: {
      via: "scim",
      connectionId: conn.id,
      groupId: id,
      displayName: existing.displayName,
    },
    tenantId: conn.tenantId,
  });
  return new NextResponse(null, { status: 204 });
}
