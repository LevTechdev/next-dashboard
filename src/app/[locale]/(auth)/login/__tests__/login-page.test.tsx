import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import LoginPage from "../page";
import { RECENT_SSO_DOMAINS_KEY } from "@/lib/recent-sso-domains";

const { loginMock, pushMock } = vi.hoisted(() => ({
  loginMock: vi.fn(),
  pushMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ locale: "en" }),
  useRouter: () => ({ push: pushMock, refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ login: loginMock }),
}));

vi.mock("next-intl", () => {
  const messages: Record<string, string> = {
    welcomeBack: "Welcome back",
    loginDescription: "Sign in to your dashboard",
    email: "Email",
    emailPlaceholder: "Email address",
    password: "Password",
    passwordPlaceholder: "Password",
    forgotPassword: "Forgot password?",
    staySignedInLabel: "Stay signed in",
    staySignedInHint: "Keep me signed in",
    loginButton: "Log in",
    loggingIn: "Logging in...",
    or: "or",
    passkeySignIn: "Sign in with a passkey",
    passkeyAnyAccount: "Passkey",
    ssoSignIn: "Sign in with enterprise SSO",
    ssoRedirecting: "Redirecting",
    ssoRecentDomains: "Recent SSO domains",
    ssoRecentDomainsShort: "Recent",
    ssoUseRecentDomain: "Use {domain}",
    ssoDiscovered: "Your organization uses {provider} for single sign-on.",
    ssoContinueWith: "Continue with {provider}",
    ssoRequiredWith: "Your organization requires {provider} for single sign-on.",
    ssoRequiredRedirect: "Your organization requires single sign-on. Redirecting…",
    noAccount: "No account?",
    createOne: "Create one",
    chooseVerifyTitle: "Choose how to verify",
    chooseVerifyDesc: "Pick a second factor",
    useAuthenticator: "Use authenticator app",
    useAuthenticatorDesc: "Use your authenticator",
    useEmailCode: "Email me a code",
    useEmailCodeDesc: "Send a code to your email",
    sendingCode: "Sending code",
    useBackupCode: "Use a backup code",
    useBackupCodeDesc: "Use a saved code",
    usePasskey: "Use a passkey",
    usePasskeyDesc: "Use this device",
    waitingForPasskey: "Waiting for passkey",
    trustDeviceLabel: "Trust this device",
    trustDeviceHint: "Skip 2FA for 30 days",
    lostAllMethods: "Lost all methods?",
    backToLogin: "Back to login",
  };
  const t = (key: string, values?: Record<string, unknown>) =>
    (messages[key] ?? key).replace(/\{(\w+)\}/g, (_match, name: string) =>
      String(values?.[name] ?? ""),
    );
  return { useTranslations: () => t };
});

vi.mock("@/components/auth/auth-testimonial", () => ({
  AuthTestimonial: () => null,
}));

vi.mock("@/components/brand/brand-logo", () => ({
  BrandLogo: () => null,
}));

vi.mock("@/components/theme/theme-toggle-button", () => ({
  ThemeToggleButton: () => null,
}));

vi.mock("@/components/security/use-resend-cooldown", () => ({
  FORGOT_PASSWORD_COOLDOWN_KEY: "test-cooldown",
  useResendCooldown: () => ({ cooldownLeft: 0, startCooldown: vi.fn() }),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  loginMock.mockReset();
  pushMock.mockReset();
  window.localStorage.clear();
  Object.defineProperty(window, "PublicKeyCredential", {
    configurable: true,
    value: () => undefined,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("LoginPage recent SSO domains", () => {
  it("fills the work email when a recent domain is selected", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(
      RECENT_SSO_DOMAINS_KEY,
      JSON.stringify([{ email: "ada@acme.example", domain: "acme.example" }]),
    );

    render(<LoginPage />);

    const email = await screen.findByPlaceholderText("Email address");
    await waitFor(() => expect(email).toBeEnabled());

    const pick = await screen.findByRole("button", { name: "Use acme.example" });
    expect(pick).toHaveTextContent("acme.example");
    await user.click(pick);

    expect(email).toHaveValue("ada@acme.example");
  });
});

describe("LoginPage SSO discovery", () => {
  it("discovers SSO by email domain and continues to the provider", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/saml/discover")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            domain: "acme.example",
            sso: true,
            providerName: "Okta",
            enforced: false,
          }),
        } as Response;
      }
      if (url.includes("/api/auth/saml/login")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ redirectUrl: "https://idp.test/auth" }),
        } as Response;
      }
      return { ok: false, status: 404, json: async () => ({}) } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<LoginPage />);

    const email = await screen.findByPlaceholderText("Email address");
    await waitFor(() => expect(email).toBeEnabled());

    await user.type(email, "ada@acme.example");
    await user.tab();

    expect(
      await screen.findByText("Your organization uses Okta for single sign-on."),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Continue with Okta" }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).includes("/api/auth/saml/login?email=")),
      ).toBe(true);
    });
  });

  it("redirects to SSO when password login reports SSO_REQUIRED", async () => {
    const user = userEvent.setup();
    loginMock.mockResolvedValueOnce({
      success: false,
      error: "SSO_REQUIRED",
      code: "SSO_REQUIRED",
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/saml/login")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ redirectUrl: "https://idp.test/auth" }),
        } as Response;
      }
      return { ok: false, status: 404, json: async () => ({}) } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<LoginPage />);

    const email = await screen.findByPlaceholderText("Email address");
    const password = screen.getByPlaceholderText("Password");
    await waitFor(() => {
      expect(email).toBeEnabled();
      expect(password).toBeEnabled();
    });

    await user.type(email, "user@acme.example");
    await user.type(password, "password");
    await user.click(screen.getByRole("button", { name: "Log in" }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).includes("/api/auth/saml/login?email=")),
      ).toBe(true);
    });
  });
});

describe("LoginPage verification chooser", () => {
  it("keeps the email-code and passkey pending states independent", async () => {
    const user = userEvent.setup();
    loginMock.mockResolvedValueOnce({ requires2FA: true, hasPasskeys: true });

    render(<LoginPage />);

    const email = await screen.findByPlaceholderText("Email address");
    const password = screen.getByPlaceholderText("Password");
    await waitFor(() => {
      expect(email).toBeEnabled();
      expect(password).toBeEnabled();
    });

    await user.type(email, "user@example.com");
    await user.type(password, "password");
    await user.click(screen.getByRole("button", { name: "Log in" }));

    expect(
      await screen.findByRole("heading", { name: "Choose how to verify" }),
    ).toBeInTheDocument();

    const emailButton = screen.getByRole("button", { name: /Email me a code/ });
    const passkeyButton = screen.getByRole("button", { name: /Use a passkey/ });
    expect(emailButton).toHaveAttribute("aria-busy", "false");
    expect(passkeyButton).toHaveAttribute("aria-busy", "false");

    // The challenge request stays in flight, so the chosen card must spin while
    // the other method remains idle (rather than both cards spinning together).
    loginMock.mockImplementationOnce(() => new Promise(() => undefined));
    await user.click(emailButton);

    await waitFor(() => {
      expect(emailButton).toHaveAttribute("aria-busy", "true");
      expect(passkeyButton).toHaveAttribute("aria-busy", "false");
    });
  });
});
