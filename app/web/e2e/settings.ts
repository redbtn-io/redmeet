/**
 * What the browser tests need, from the environment. Without it they skip,
 * like the suites that need a database. See README.md.
 */
export const E2E = {
  mongoUri: process.env.TEST_MONGODB_URI,
  liveKitUrl: process.env.TEST_LIVEKIT_URL,
  liveKitKey: process.env.TEST_LIVEKIT_API_KEY ?? '',
  liveKitSecret: process.env.TEST_LIVEKIT_API_SECRET ?? '',
  /** `next dev` by default. `start` runs what `next build` made. */
  server: process.env.TEST_APP_SERVER === 'start' ? 'start' : 'dev',
};

export const ready = Boolean(E2E.mongoUri && E2E.liveKitUrl);

export interface Ports {
  app: number;
  /** The app's way to LiveKit: a gate the test can hold or cut. */
  media: number;
  /** The app's calendar gateway: a stand-in the test answers for. */
  gateway: number;
}

declare module 'vitest' {
  export interface ProvidedContext {
    ports: Ports;
  }
}

function database(name: string): string {
  const [base = '', query] = (E2E.mongoUri ?? '').split('?');
  return `${base.replace(/\/[^/]*$/, '')}/${name}${query ? `?${query}` : ''}`;
}

/** The environment of the app under test, and of the tests that seed it. */
export function appEnv(ports: Ports): Record<string, string> {
  return {
    BASE_URL: `http://localhost:${ports.app}`,
    MONGODB_URI: database('redmeet-e2e'),
    AUTH_MONGODB_URI: database('redmeet-e2e-auth'),
    JWT_SECRET: 'e2e-jwt-secret-that-is-long-enough',
    REDMEET_DEFAULT_BRAND_ID: 'redmeet',
    REDMEET_ENCRYPTION_KEY: 'ab'.repeat(32),
    LIVEKIT_URL: `ws://127.0.0.1:${ports.media}`,
    LIVEKIT_API_KEY: E2E.liveKitKey,
    LIVEKIT_API_SECRET: E2E.liveKitSecret,
    MCP_GATEWAY_URL: `http://127.0.0.1:${ports.gateway}`,
    REDBTN_API_URL: `http://127.0.0.1:${ports.gateway}`,
    ACCOUNTS_URL: `http://127.0.0.1:${ports.gateway}`,
  };
}
