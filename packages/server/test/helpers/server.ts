import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const serverEntry = path.join(repoRoot, 'packages/server/src/index.ts');
const tsx = path.join(repoRoot, 'node_modules/tsx/dist/cli.mjs');

/** Bind-test a free port and release it — the tests never attach to a server they didn't start. */
export async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

export interface TestServer {
  port: number;
  stop(): Promise<void>;
}

/** Boot the real server (`packages/server/src/index.ts`) as a child process on a free PORT. */
export async function startTestServer(
  opts: { dev?: boolean; env?: Record<string, string> } = {},
): Promise<TestServer> {
  const port = await freePort();
  const child: ChildProcess = spawn(process.execPath, [tsx, serverEntry], {
    cwd: repoRoot,
    detached: true, // its own process group: tsx spawns a grandchild that owns the port
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: opts.dev ? 'development' : 'production',
      ...opts.env, // last: a test names its own database and its own knobs here
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout?.on('data', (chunk: Buffer) => (log += chunk.toString()));
  child.stderr?.on('data', (chunk: Buffer) => (log += chunk.toString()));

  const deadline = Date.now() + 20_000;
  while (!(await portOpen(port))) {
    if (child.exitCode !== null || Date.now() > deadline) {
      child.kill('SIGKILL');
      throw new Error(`server on PORT=${port} never came up (exit ${child.exitCode})\n${log}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  return {
    port,
    stop: () => kill(child),
  };
}

function kill(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (child.exitCode !== null || pid === undefined) return Promise.resolve();
  return new Promise((resolve) => {
    child.once('exit', () => resolve());
    // SIGKILL on the child alone leaves tsx's grandchild holding the port (the leak that OOM-kills a suite)
    try {
      process.kill(-child.pid!, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  });
}

export const BASE_URL = (port: number): string => `http://127.0.0.1:${port}`;
