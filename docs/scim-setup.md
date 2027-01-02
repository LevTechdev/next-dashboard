# SCIM 2.0 Directory Provisioning Setup

This guide covers connecting Okta or Microsoft Entra ID (Azure AD) to the
Next Dashboard SCIM 2.0 API. SCIM provisioning is enabled per workspace from
**Settings → SSO / Enterprise → SCIM directory provisioning**.

## Prerequisites

1. An SSO connection exists for the workspace (required to store the SCIM
   configuration).
2. The SSO connection has at least one verified email domain (recommended so
   provisioned users line up with identity discovery).
3. The workspace admin generates a SCIM bearer token from the SSO settings
   card. The plaintext token is shown **once**; only its SHA-256 hash is stored.

## Connection details

- **SCIM base URL:** `https://<your-app-domain>/api/scim/v2`
- **Authentication:** `Authorization: Bearer scim_...`
- **Content type:** `application/scim+json`

Supported resources and endpoints:

| Endpoint                             | Methods                         | Notes                                     |
| ------------------------------------ | ------------------------------- | ----------------------------------------- |
| `/api/scim/v2/Users`                 | `GET`, `POST`                   | List/create workspace users               |
| `/api/scim/v2/Users/:id`             | `GET`, `PUT`, `PATCH`, `DELETE` | Full replace, partial update, deprovision |
| `/api/scim/v2/Groups`                | `GET`, `POST`                   | List/create groups                        |
| `/api/scim/v2/Groups/:id`            | `GET`, `PUT`, `PATCH`, `DELETE` | Full replace, partial update, delete      |
| `/api/scim/v2/ServiceProviderConfig` | `GET`                           | Capability discovery                      |
| `/api/scim/v2/ResourceTypes`         | `GET`                           | User/Group resource types                 |
| `/api/scim/v2/Schemas`               | `GET`                           | Minimal schema discovery                  |

## Supported filters and PATCH operations

**Users filters:** `userName` (`eq`, `co`, `sw`), `emails.value` (`eq`, `co`,
`sw`), `externalId` (`eq`, `co`, `sw`), `id eq`, `active eq`,
`name.formatted` / `displayName` (`eq`, `co`, `sw`).

**Groups filters:** `displayName` (`eq`, `co`, `sw`), `externalId` (`eq`, `co`,
`sw`), `id eq`, `members.value eq`.

**User PATCH paths:** `active`, `name`, `name.givenName`, `name.familyName`,
`name.formatted`, `displayName`, `userName`, `emails`, `emails.value`,
`emails[type eq "work"].value`, `externalId`.

**Group PATCH paths:** `displayName`, `externalId`, `members`
(add/replace/remove), and `members[value eq "<userId>"]` (add/remove).

Unsupported filters and PATCH paths return SCIM error payloads with
`invalidFilter` / `invalidValue` rather than silently succeeding.

## Group → role mapping

Groups whose `displayName` matches a role name — `ADMIN`, `MANAGER`, `STAFF`,
or `CLIENT` (case-insensitive), optionally prefixed with `role:` such as
`role:admin` — map their members to that application role. When a user belongs
to multiple mapped groups the highest-privilege role wins (`ADMIN > MANAGER >
STAFF > CLIENT`). Removing a user from all mapped groups resets them to
`STAFF`. The same mapping is applied to SAML `groups` / `roles` assertion
claims on SSO login.

> Only map groups to `ADMIN` deliberately; an IdP group becomes an
> administrative role on every SCIM sync.

## Okta setup

1. In Okta Admin, open your Next Dashboard app integration → **Provisioning**.
2. Set **SCIM connector base URL** to `https://<your-app-domain>/api/scim/v2`.
3. Set **Unique identifier field for users** to `userName`.
4. Enable supported actions: **Create Users**, **Update User Attributes**,
   **Deactivate Users**, and **Push Groups** (optional).
5. Under **Authentication Mode**, choose **HTTP Header** and paste the bearer
   token generated in Next Dashboard.
6. Test connector configuration, then assign users/groups. Okta sends
   `userName`, `name.givenName`, `name.familyName`, `active`, and group
   membership operations supported above.

## Microsoft Entra ID (Azure AD) setup

1. In Entra Admin Center, open the Next Dashboard enterprise application →
   **Provisioning** → **Automatic**.
2. Set **Tenant URL** to `https://<your-app-domain>/api/scim/v2`.
3. Set **Secret Token** to the generated bearer token.
4. Click **Test Connection**, then save.
5. Under **Mappings**, map Active Directory attributes to SCIM `userName`,
   `name.givenName`, `name.familyName`, `displayName`, and `active`. Keep
   `externalId` mapped to the Entra object ID if your tenant uses it.
6. Start provisioning. Entra's group sync uses the Groups endpoints; name
   synced security groups using the role convention above if you want them to
   drive roles.

## Token rotation and revoking access

- **Rotate** in the SSO settings panel or `POST /api/auth/saml/scim/token`
  issues a new token and invalidates the previous one immediately. Update the
  IdP connector's token after rotating.
- **Disable SCIM** / `DELETE /api/auth/saml/scim/token` clears the token hash
  and turns off provisioning; existing users remain in the workspace.
- Deactivating or deleting a user via SCIM revokes their sessions and refresh
  tokens and removes them from synced groups.
- Audit events (`SCIM_TOKEN_ROTATED`, `SCIM_TOKEN_REVOKED`,
  `SCIM_USER_PROVISIONED`, `SCIM_USER_UPDATED`, `SCIM_USER_DEPROVISIONED`,
  `SCIM_GROUP_PROVISIONED`, `SCIM_GROUP_UPDATED`, `SCIM_GROUP_DELETED`) are
  recorded in the SecurityEvent chain and visible in the Security Center feed.
