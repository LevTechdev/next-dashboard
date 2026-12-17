import { describe, expect, it, vi } from "vitest";
import {
  RECENT_SSO_DOMAINS_KEY,
  readRecentSsoDomains,
  rememberSsoDomain,
  ssoDomainFromEmail,
  type RecentSsoStorage,
} from "./recent-sso-domains";

function memoryStorage(initial?: string) {
  const values = new Map<string, string>();
  if (initial !== undefined) values.set(RECENT_SSO_DOMAINS_KEY, initial);

  return {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      values.set(key, value);
    }),
    raw: () => values.get(RECENT_SSO_DOMAINS_KEY),
  } satisfies RecentSsoStorage & { raw: () => string | undefined };
}

describe("ssoDomainFromEmail", () => {
  it("normalizes a valid work email domain", () => {
    expect(ssoDomainFromEmail("  Ada@Acme.Example  ")).toBe("acme.example");
    expect(ssoDomainFromEmail("user@sub.acme.co.uk")).toBe("sub.acme.co.uk");
  });

  it("rejects values without a usable dotted domain", () => {
    expect(ssoDomainFromEmail("")).toBeNull();
    expect(ssoDomainFromEmail("user")).toBeNull();
    expect(ssoDomainFromEmail("@acme.example")).toBeNull();
    expect(ssoDomainFromEmail("user@localhost")).toBeNull();
    expect(ssoDomainFromEmail("user@-acme.example")).toBeNull();
  });
});

describe("recent SSO domains", () => {
  it("keeps newest domains first and de-duplicates by domain", () => {
    const storage = memoryStorage();

    rememberSsoDomain("one@acme.example", storage);
    rememberSsoDomain("two@beta.example", storage);
    rememberSsoDomain("three@gamma.example", storage);
    rememberSsoDomain("four@delta.example", storage);

    expect(readRecentSsoDomains(storage).map((entry) => entry.domain)).toEqual([
      "delta.example",
      "gamma.example",
      "beta.example",
    ]);

    rememberSsoDomain("new@acme.example", storage);
    expect(readRecentSsoDomains(storage)).toEqual([
      { email: "new@acme.example", domain: "acme.example" },
      { email: "four@delta.example", domain: "delta.example" },
      { email: "three@gamma.example", domain: "gamma.example" },
    ]);
  });

  it("ignores malformed and duplicate stored entries", () => {
    const storage = memoryStorage(
      JSON.stringify([
        { email: "not-an-email" },
        { email: "first@acme.example" },
        { email: "second@acme.example" },
        "junk",
        null,
        { email: "valid@beta.example" },
      ]),
    );

    expect(readRecentSsoDomains(storage)).toEqual([
      { email: "first@acme.example", domain: "acme.example" },
      { email: "valid@beta.example", domain: "beta.example" },
    ]);
  });

  it("fails open when storage contains corrupt JSON", () => {
    expect(readRecentSsoDomains(memoryStorage("{"))).toEqual([]);
  });

  it("does not throw when storage is unavailable or blocked", () => {
    const blocked: RecentSsoStorage = {
      getItem: vi.fn(() => {
        throw new Error("blocked");
      }),
      setItem: vi.fn(() => {
        throw new Error("blocked");
      }),
    };

    expect(readRecentSsoDomains(blocked)).toEqual([]);
    expect(rememberSsoDomain("user@acme.example", blocked)).toEqual([
      { email: "user@acme.example", domain: "acme.example" },
    ]);
    expect(rememberSsoDomain("user@acme.example", null)).toEqual([]);
  });
});
