import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// tokens.css lives at <repo root>/design/system, outside the client root the dev server mounts.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export default defineConfig({
  build: { outDir: 'dist' },
  server: { fs: { allow: [repoRoot] } },
});
