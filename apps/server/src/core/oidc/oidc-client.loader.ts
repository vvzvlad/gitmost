import { pathToFileURL } from 'node:url';
import { esmImport } from '../../common/helpers/esm-import';

/** The `openid-client` v6 API surface the login flow uses. */
export type OpenIdClient = typeof import('openid-client');

let modulePromise: Promise<OpenIdClient> | null = null;

/**
 * Lazily loads the ESM-only `openid-client` package from this CommonJS build
 * (cached). See common/helpers/esm-import.ts for why a plain `import()` cannot
 * be used here.
 */
export function loadOpenIdClient(): Promise<OpenIdClient> {
  if (!modulePromise) {
    modulePromise = (async () => {
      const entry = require.resolve('openid-client');
      return (await esmImport(pathToFileURL(entry).href)) as OpenIdClient;
    })().catch((err) => {
      // Do not cache a rejected import: allow the next call to retry.
      modulePromise = null;
      throw err;
    });
  }
  return modulePromise;
}
