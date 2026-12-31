/**
 * Loaded into the app under test (NODE_OPTIONS --import). It cuts the app
 * off from everything outside this machine, so that no test can reach a
 * live service, whatever the code under test decides to call.
 */
const real = globalThis.fetch;
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);

globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (!LOCAL.has(url.hostname)) return Promise.reject(new TypeError(`blocked in tests: ${url.origin}`));
  return real(input, init);
};
