import { build } from 'esbuild'
import { chmod, readFile, readdir, writeFile } from 'node:fs/promises'

// Only online profiles require the optional platform credential store.
const { metafile } = await build({
  metafile: true,
  entryPoints: ['src/index.ts'], outfile: 'dist/index.js',
  external: ['@napi-rs/keyring'],
  bundle: true, platform: 'node', target: 'node22', format: 'esm',
  banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);` },
  legalComments: 'inline',
})
await chmod('dist/index.js', 0o755)

// Include the licenses of the packages actually bundled, including nested dependencies.
const packages = new Set()
for (const file of Object.keys(metafile.outputs['dist/index.js'].inputs)) {
  const dir = file.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0]
  if (dir) packages.add(dir)
}
const notices = []
for (const dir of [...packages].sort()) {
  const { name, version } = JSON.parse(await readFile(`${dir}/package.json`, 'utf8'))
  const files = (await readdir(dir)).filter(file => /^(license|copying|notice)\b/i.test(file)).sort()
  if (!files.some(file => /^(license|copying)\b/i.test(file))) throw new Error(`Missing license for ${name}`)
  notices.push(`${name}@${version}`)
  for (const file of files) notices.push((await readFile(`${dir}/${file}`, 'utf8')).trim())
}
await writeFile('dist/THIRD-PARTY-NOTICES.txt', notices.join('\n\n') + '\n')
