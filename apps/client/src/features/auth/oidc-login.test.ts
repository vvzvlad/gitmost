import { describe, it, expect } from "vitest";
import { findOidcProvider, oidcErrorMessage } from "./oidc-login";

const t = (key: string) => `t:${key}`;

describe("findOidcProvider", () => {
  it("returns the oidc provider and ignores other types", () => {
    const providers = [
      { id: "1", name: "Google", type: "google" },
      { id: "2", name: "Example SSO", type: "oidc" },
    ];
    expect(findOidcProvider(providers)?.name).toBe("Example SSO");
    expect(findOidcProvider([providers[0]])).toBeUndefined();
    expect(findOidcProvider(undefined)).toBeUndefined();
  });
});

describe("oidcErrorMessage", () => {
  it("returns null without an error code", () => {
    expect(oidcErrorMessage(null, t)).toBeNull();
  });

  it("gives each known code its own message", () => {
    const codes = [
      "not_configured",
      "provider_error",
      "invalid_state",
      "missing_email",
      "email_not_verified",
      "email_domain_not_allowed",
      "signup_disabled",
      "user_disabled",
      "account_conflict",
    ];
    const messages = codes.map((c) => oidcErrorMessage(c, t));
    expect(new Set(messages).size).toBe(codes.length);
  });

  it("falls back to a generic message for login_failed and unknown codes", () => {
    expect(oidcErrorMessage("login_failed", t)).toBe(oidcErrorMessage("whatever", t));
  });
});
