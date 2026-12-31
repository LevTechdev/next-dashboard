-- SCIM 2.0 directory provisioning: per-tenant bearer token + synced groups.
ALTER TABLE "SsoConnection" ADD COLUMN "scimEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "SsoConnection" ADD COLUMN "scimTokenHash" TEXT;
ALTER TABLE "SsoConnection" ADD COLUMN "scimTokenHint" TEXT;
ALTER TABLE "SsoConnection" ADD COLUMN "scimUpdatedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "SsoConnection_scimTokenHash_key" ON "SsoConnection"("scimTokenHash");

CREATE TABLE "ScimGroup" (
  "id"          TEXT         NOT NULL,
  "tenantId"    TEXT         NOT NULL,
  "displayName" TEXT         NOT NULL,
  "externalId"  TEXT,
  "memberIds"   TEXT[]       NOT NULL DEFAULT ARRAY[]::TEXT[],
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ScimGroup_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ScimGroup_tenantId_displayName_key" ON "ScimGroup"("tenantId", "displayName");
CREATE INDEX "ScimGroup_tenantId_idx" ON "ScimGroup"("tenantId");
ALTER TABLE "ScimGroup"
  ADD CONSTRAINT "ScimGroup_tenantId_fkey"
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
