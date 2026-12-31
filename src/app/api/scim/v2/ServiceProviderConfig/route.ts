import { authenticateScim, SCIM_SCHEMAS, scimResponse, scimUnauthorized } from "@/lib/scim";

export const dynamic = "force-dynamic";

/** GET /api/scim/v2/ServiceProviderConfig */
export async function GET(req: Request) {
  const conn = await authenticateScim(req);
  if (!conn) return scimUnauthorized();
  return scimResponse({
    schemas: [SCIM_SCHEMAS.serviceProviderConfig],
    documentationUri: "https://www.rfc-editor.org/rfc/rfc7643",
    patch: { supported: true },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: 200 },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: false },
    authenticationSchemes: [
      {
        type: "oauthbearertoken",
        name: "OAuth Bearer Token",
        description: "Per-workspace SCIM bearer token",
        primary: true,
      },
    ],
    meta: {
      resourceType: "ServiceProviderConfig",
      location: "/api/scim/v2/ServiceProviderConfig",
    },
  });
}
