import { build } from 'esbuild'
import { chmod } from 'node:fs/promises'

// Only online profiles require the optional platform credential store.
await build({
  entryPoints: ['src/index.ts'], outfile: 'dist/index.js',
  external: ['@napi-rs/keyring'],
  bundle: true, platform: 'node', target: 'node22', format: 'esm',
  banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);` },
  legalComments: 'inline',
})
await chmod('dist/index.js', 0o755)
