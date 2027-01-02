-- Single logout (SLO): optional IdP LogoutRequest endpoint on SSO connections.
ALTER TABLE "SsoConnection" ADD COLUMN "sloUrl" TEXT;
