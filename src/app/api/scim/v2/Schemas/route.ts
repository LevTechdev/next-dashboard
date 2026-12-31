import {
  authenticateScim,
  SCIM_SCHEMAS,
  scimListResponse,
  scimResponse,
  scimUnauthorized,
} from "@/lib/scim";

export const dynamic = "force-dynamic";

/** GET /api/scim/v2/Schemas — minimal discovery document for IdP connectors. */
export async function GET(req: Request) {
  const conn = await authenticateScim(req);
  if (!conn) return scimUnauthorized();
  const resources = [
    {
      id: SCIM_SCHEMAS.user,
      name: "User",
      description: "SCIM 2.0 User",
      attributes: [
        {
          name: "userName",
          type: "string",
          multiValued: false,
          required: true,
          uniqueness: "server",
        },
        { name: "name", type: "complex", multiValued: false, required: false },
        { name: "emails", type: "complex", multiValued: true, required: false },
        { name: "active", type: "boolean", multiValued: false, required: false },
      ],
      meta: { resourceType: "Schema", location: "/api/scim/v2/Schemas/User" },
    },
    {
      id: SCIM_SCHEMAS.group,
      name: "Group",
      description: "SCIM 2.0 Group",
      attributes: [
        { name: "displayName", type: "string", multiValued: false, required: true },
        { name: "members", type: "complex", multiValued: true, required: false },
      ],
      meta: { resourceType: "Schema", location: "/api/scim/v2/Schemas/Group" },
    },
  ];
  return scimResponse(scimListResponse(resources, resources.length, 1));
}
