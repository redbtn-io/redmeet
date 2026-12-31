import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { TestProject } from 'vitest/node';

import { appEnv, E2E, ready, type Ports } from './settings';

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.join(here, '..');

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

/** Runs the app once for all browser tests. */
export default async function setup(project: TestProject): Promise<(() => Promise<void>) | void> {
  if (!ready) return;
  const ports: Ports = { app: await freePort(), media: await freePort(), gateway: await freePort() };
  project.provide('ports', ports);

  const next = path.join(web, '..', 'node_modules', 'next', 'dist', 'bin', 'next');
  const app: ChildProcess = spawn(
    process.execPath,
    [next, E2E.server, '--port', String(ports.app), '--hostname', '127.0.0.1'],
    {
      cwd: web,
      // Next has children of its own; a group of their own ends them together.
      detached: true,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        NODE_ENV: E2E.server === 'start' ? 'production' : 'development',
        NEXT_TELEMETRY_DISABLED: '1',
        NODE_OPTIONS: `--import ${pathToFileURL(path.join(here, 'local-only.mjs')).href}`,
        ...appEnv(ports),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  const keep = (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-8000);
    if (process.env.TEST_APP_LOG) process.stdout.write(chunk);
  };
  app.stdout?.on('data', keep);
  app.stderr?.on('data', keep);
  const stop = async () => {
    if (app.exitCode !== null || !app.pid) return;
    const gone = new Promise((resolve) => app.once('exit', resolve));
    process.kill(-app.pid, 'SIGKILL');
    await gone;
  };

  const deadline = Date.now() + 120_000;
  for (;;) {
    const answer = await fetch(`http://127.0.0.1:${ports.app}/robots.txt`).catch(() => null);
    if (answer?.ok) return stop;
    if (app.exitCode !== null || Date.now() > deadline) {
      await stop();
      throw new Error(`the app did not start:\n${output}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}
