import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  authenticateScim,
  parseMemberIds,
  parseScimFilter,
  parseScimPagination,
  scimError,
  scimListResponse,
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

async function usersByIdFor(tenantId: string, groups: Array<{ memberIds: string[] }>) {
  const ids = [...new Set(groups.flatMap((group) => group.memberIds))];
  if (ids.length === 0) return new Map<string, { name: string; email: string }>();
  const users = await prisma.user.findMany({
    where: { tenantId, id: { in: ids } },
    select: { id: true, name: true, email: true },
  });
  return new Map(users.map((user) => [user.id, { name: user.name, email: user.email }]));
}

/** GET /api/scim/v2/Groups */
export async function GET(req: Request) {
  const conn = await authenticateScim(req);
  if (!conn) return scimUnauthorized();

  const url = new URL(req.url);
  const { startIndex, count } = parseScimPagination(url);
  const rawFilter = url.searchParams.get("filter");
  let where: Prisma.ScimGroupWhereInput = { tenantId: conn.tenantId };
  if (rawFilter) {
    const filter = parseScimFilter(rawFilter);
    if (!filter) return scimError(400, "Malformed filter expression", "invalidFilter");
    if (
      filter.attribute === "displayName" &&
      (filter.operator === "eq" || filter.operator === "co")
    ) {
      where = {
        ...where,
        displayName:
          filter.operator === "eq" ? filter.value : { contains: filter.value, mode: "insensitive" },
      };
    } else if (filter.attribute === "externalId" && filter.operator === "eq") {
      where = { ...where, externalId: filter.value };
    } else {
      return scimError(400, `Unsupported filter: ${rawFilter}`, "invalidFilter");
    }
  }

  const [totalResults, groups] = await Promise.all([
    prisma.scimGroup.count({ where }),
    prisma.scimGroup.findMany({
      where,
      orderBy: { displayName: "asc" },
      skip: startIndex - 1,
      take: count,
      select: groupSelect,
    }),
  ]);
  const usersById = await usersByIdFor(conn.tenantId, groups);
  return scimResponse(
    scimListResponse(
      groups.map((group) => toScimGroup(group, usersById)),
      totalResults,
      startIndex,
    ),
  );
}

/** POST /api/scim/v2/Groups */
export async function POST(req: Request) {
  const conn = await authenticateScim(req);
  if (!conn) return scimUnauthorized();

  const body = await req.json().catch(() => null);
  const record = (body ?? {}) as Record<string, unknown>;
  const displayName = typeof record.displayName === "string" ? record.displayName.trim() : "";
  if (!displayName) return scimError(400, "displayName is required", "invalidValue");
  const externalId =
    typeof record.externalId === "string" && record.externalId.trim()
      ? record.externalId.trim()
      : null;
  const memberIds = parseMemberIds(record.members);
  if (!(await validGroupMembers(conn.tenantId, memberIds))) {
    return scimError(400, "One or more members do not belong to this workspace", "invalidValue");
  }

  const duplicate = await prisma.scimGroup.findFirst({
    where: { tenantId: conn.tenantId, displayName },
    select: { id: true },
  });
  if (duplicate)
    return scimError(409, "A group with this displayName already exists", "uniqueness");

  const group = await prisma.scimGroup.create({
    data: { tenantId: conn.tenantId, displayName, externalId, memberIds },
    select: groupSelect,
  });
  const usersById = await usersByIdFor(conn.tenantId, [group]);
  return scimResponse(toScimGroup(group, usersById), 201, {
    Location: `/api/scim/v2/Groups/${group.id}`,
  });
}
