-- Domain ownership verification (DNS TXT) and optional enforced SSO.
ALTER TABLE "SsoConnection" ADD COLUMN "verifiedEmailDomains" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "SsoConnection" ADD COLUMN "enforceSso" BOOLEAN NOT NULL DEFAULT false;

-- Domains configured before verification existed are trusted as verified so
-- migrating deployments keep routing and enforcing existing SSO connections.
UPDATE "SsoConnection" SET "verifiedEmailDomains" = "emailDomains";
