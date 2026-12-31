-- Replace the single optional emailDomain with a list of routing domains so a
-- tenant can discover its identity provider from any of its email domains.
ALTER TABLE "SsoConnection" ADD COLUMN "emailDomains" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

UPDATE "SsoConnection"
SET "emailDomains" = ARRAY[LOWER(TRIM("emailDomain"))]
WHERE "emailDomain" IS NOT NULL AND TRIM("emailDomain") <> '';

DROP INDEX IF EXISTS "SsoConnection_emailDomain_idx";

ALTER TABLE "SsoConnection" DROP COLUMN "emailDomain";
