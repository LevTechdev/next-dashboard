-- SCIM hardening: per-tenant externalId for SCIM Users.
ALTER TABLE "User" ADD COLUMN "scimExternalId" TEXT;
CREATE UNIQUE INDEX "User_tenantId_scimExternalId_key" ON "User"("tenantId", "scimExternalId");
