import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockResolveTxt } = vi.hoisted(() => ({ mockResolveTxt: vi.fn() }));

vi.mock("node:dns/promises", () => ({ resolveTxt: mockResolveTxt }));

import {
  SSO_DOMAIN_TXT_OWNER,
  SSO_DOMAIN_TXT_PREFIX,
  resolveSsoDomainTxt,
  ssoDomainTxtRecord,
  ssoDomainVerificationToken,
  verifySsoDomainOwnership,
} from "./sso-domain-verification";

describe("SSO domain verification helpers", () => {
  beforeEach(() => {
    mockResolveTxt.mockReset();
  });

  it("derives a deterministic per-connection, per-domain token", () => {
    const a = ssoDomainVerificationToken("conn-1", "Acme.com");
    const b = ssoDomainVerificationToken("conn-1", "acme.com");
    const other = ssoDomainVerificationToken("conn-2", "acme.com");
    const otherDomain = ssoDomainVerificationToken("conn-1", "acme.co.uk");

    expect(a).toBe(b);
    expect(a).toMatch(/^[a-f0-9]{32}$/);
    expect(a).not.toBe(other);
    expect(a).not.toBe(otherDomain);
  });

  it("builds the DNS TXT record name and value", () => {
    const record = ssoDomainTxtRecord("conn-1", " Acme.com ");
    expect(record.domain).toBe("acme.com");
    expect(record.recordName).toBe(`${SSO_DOMAIN_TXT_OWNER}.acme.com`);
    expect(record.recordValue).toBe(
      `${SSO_DOMAIN_TXT_PREFIX}${ssoDomainVerificationToken("conn-1", "acme.com")}`,
    );
  });

  it("flattens TXT chunks and treats missing records as empty", async () => {
    mockResolveTxt.mockResolvedValueOnce([["first-part", "-second-part"], ["other"]]);
    expect(await resolveSsoDomainTxt("_nextdashboard-sso.acme.com")).toEqual([
      "first-part-second-part",
      "other",
    ]);

    mockResolveTxt.mockRejectedValueOnce(
      Object.assign(new Error("not found"), { code: "ENOTFOUND" }),
    );
    expect(await resolveSsoDomainTxt("_nextdashboard-sso.missing.example")).toEqual([]);
  });

  it("rethrows unexpected DNS failures", async () => {
    mockResolveTxt.mockRejectedValueOnce(
      Object.assign(new Error("dns down"), { code: "SERVFAIL" }),
    );
    await expect(resolveSsoDomainTxt("_nextdashboard-sso.acme.com")).rejects.toThrow("dns down");
  });

  it("matches ownership only when the exact TXT value is published", async () => {
    const record = ssoDomainTxtRecord("conn-1", "acme.com");

    mockResolveTxt.mockResolvedValueOnce([[record.recordValue]]);
    expect(await verifySsoDomainOwnership("conn-1", "acme.com")).toEqual({
      verified: true,
      record,
    });

    mockResolveTxt.mockResolvedValueOnce([["nextdashboard-sso-verify=wrong-token"]]);
    expect((await verifySsoDomainOwnership("conn-1", "acme.com")).verified).toBe(false);
  });
});
