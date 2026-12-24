import { IAuthProvider } from "@/features/workspace/types/workspace.types.ts";

// Query parameter the server adds to the login URL when an OIDC login failed.
export const OIDC_ERROR_PARAM = "sso_error";

export function findOidcProvider(
  providers: IAuthProvider[] | undefined,
): IAuthProvider | undefined {
  return providers?.find((p) => p.type === "oidc");
}

/**
 * Message for the error code the server puts on the login URL. The full
 * technical reason is in the server log; the code is all the URL carries.
 * Every key is a literal t() call so the string extraction sees it.
 */
export function oidcErrorMessage(
  code: string | null,
  t: (key: string) => string,
): string | null {
  if (!code) return null;
  switch (code) {
    case "not_configured":
      return t("Single sign-on is not enabled on this server.");
    case "provider_error":
      return t("The identity provider reported an error or could not be reached.");
    case "invalid_state":
      return t("The sign-in request expired or did not match. Please try again.");
    case "missing_email":
      return t("The identity provider did not share an email address with the app.");
    case "email_not_verified":
      return t("The email address is not verified at the identity provider.");
    case "email_domain_not_allowed":
      return t("The email domain is not approved for this workspace.");
    case "signup_disabled":
      return t(
        "No account exists for this identity and automatic sign-up is disabled. Ask an administrator for access.",
      );
    case "user_disabled":
      return t("This account is deactivated.");
    case "account_conflict":
      return t("This account is already linked to a different identity at the provider.");
    default:
      return t("The sign-in could not be completed.");
  }
}
