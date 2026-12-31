import {
  authenticateScim,
  SCIM_SCHEMAS,
  scimListResponse,
  scimResponse,
  scimUnauthorized,
} from "@/lib/scim";

export const dynamic = "force-dynamic";

/** GET /api/scim/v2/ResourceTypes */
export async function GET(req: Request) {
  const conn = await authenticateScim(req);
  if (!conn) return scimUnauthorized();
  const resources = [
    {
      schemas: [SCIM_SCHEMAS.resourceType],
      id: "User",
      name: "User",
      endpoint: "/Users",
      description: "Workspace user",
      schema: SCIM_SCHEMAS.user,
      schemaExtensions: [],
      meta: { resourceType: "ResourceType", location: "/api/scim/v2/ResourceTypes/User" },
    },
    {
      schemas: [SCIM_SCHEMAS.resourceType],
      id: "Group",
      name: "Group",
      endpoint: "/Groups",
      description: "Workspace SCIM group",
      schema: SCIM_SCHEMAS.group,
      schemaExtensions: [],
      meta: { resourceType: "ResourceType", location: "/api/scim/v2/ResourceTypes/Group" },
    },
  ];
  return scimResponse(scimListResponse(resources, resources.length, 1));
}
