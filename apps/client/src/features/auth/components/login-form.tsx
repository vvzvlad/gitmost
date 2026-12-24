import { z } from "zod/v4";
import { useForm } from "@mantine/form";
import { zod4Resolver } from "mantine-form-zod-resolver";
import useAuth from "@/features/auth/hooks/use-auth";
import {
  Container,
  Title,
  TextInput,
  Button,
  PasswordInput,
  Box,
  Anchor,
  Group,
  Alert,
  Divider,
} from "@mantine/core";
import classes from "./auth.module.css";
import { useRedirectIfAuthenticated } from "@/features/auth/hooks/use-redirect-if-authenticated.ts";
import { Link, useSearchParams } from "react-router-dom";
import APP_ROUTE from "@/lib/app-route.ts";
import { useTranslation } from "react-i18next";
import { useWorkspacePublicDataQuery } from "@/features/workspace/queries/workspace-query.ts";
import { Error404 } from "@/components/ui/error-404.tsx";
import React from "react";
import { AuthLayout } from "./auth-layout.tsx";
import {
  findOidcProvider,
  OIDC_ERROR_PARAM,
  oidcErrorMessage,
} from "@/features/auth/oidc-login.ts";

const formSchema = z.object({
  email: z
    .email()
    .min(1, { message: "email is required" }),
  password: z.string().min(1, { message: "Password is required" }),
});
type FormValues = z.infer<typeof formSchema>;

export function LoginForm() {
  const { t } = useTranslation();
  const { signIn, ssoSignIn, isLoading } = useAuth();
  const [searchParams] = useSearchParams();
  useRedirectIfAuthenticated();
  const {
    data: workspace,
    isLoading: isDataLoading,
    isError,
    error,
  } = useWorkspacePublicDataQuery();
  const oidcProvider = findOidcProvider(workspace?.authProviders);
  // With enforced SSO the server refuses password logins, so the form is hidden.
  const showPasswordForm = !(workspace?.enforceSso && oidcProvider);
  const ssoError = oidcErrorMessage(searchParams.get(OIDC_ERROR_PARAM), t);

  const form = useForm<FormValues>({
    validate: zod4Resolver(formSchema),
    initialValues: {
      email: "",
      password: "",
    },
  });

  async function onSubmit(data: FormValues) {
    await signIn(data);
  }

  function handleValidationFailure(errors: Record<string, unknown>) {
    const firstInvalidId = Object.keys(errors)[0];
    if (firstInvalidId) {
      document.getElementById(firstInvalidId)?.focus();
    }
  }

  if (isDataLoading) {
   return null;
  }

  if (isError && error?.["response"]?.status === 404) {
    return <Error404 />;
  }

  return (
    <AuthLayout>
      <Container size={420} className={classes.container}>
        <Box p="xl" className={classes.containerBox}>
          <Title order={1} size="h2" ta="center" fw={500} mb="md">
            {t("Login")}
          </Title>

          {ssoError && (
            <Alert color="red" mb="md" role="alert">
              {ssoError}
            </Alert>
          )}

          <form
            hidden={!showPasswordForm}
            onSubmit={form.onSubmit(onSubmit, handleValidationFailure)}
          >
            <TextInput
              id="email"
              type="email"
              label={t("Email")}
              placeholder="email@example.com"
              variant="filled"
              autoComplete="email"
              errorProps={{ role: "alert" }}
              {...form.getInputProps("email")}
            />

            <PasswordInput
              id="password"
              label={t("Password")}
              placeholder={t("Your password")}
              variant="filled"
              mt="md"
              autoComplete="current-password"
              errorProps={{ role: "alert" }}
              visibilityToggleButtonProps={{
                "aria-label": t("Toggle password visibility"),
                "aria-hidden": false,
                tabIndex: 0,
              }}
              {...form.getInputProps("password")}
            />

            <Group justify="flex-end" mt="sm">
              <Anchor
                to={APP_ROUTE.AUTH.FORGOT_PASSWORD}
                component={Link}
                underline="never"
                size="sm"
              >
                {t("Forgot your password?")}
              </Anchor>
            </Group>

            <Button type="submit" fullWidth mt="md" loading={isLoading}>
              {t("Sign In")}
            </Button>
          </form>

          {oidcProvider && (
            <>
              {showPasswordForm && <Divider my="md" />}
              <Button
                variant="default"
                fullWidth
                loading={isLoading}
                onClick={() => ssoSignIn()}
              >
                {t("Sign in with {{name}}", { name: oidcProvider.name })}
              </Button>
            </>
          )}
        </Box>
      </Container>
    </AuthLayout>
  );
}
