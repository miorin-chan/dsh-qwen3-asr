import { readFile, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'

// The desktop loader supplies React, its JSX runtime and the DSH controls. Only
// the shared settings layout and this plugin's code belong in the artifact.
const { name } = JSON.parse(await readFile('package.json', 'utf8'))
const { outputFiles } = await build({
  entryPoints: ['panel.js'], platform: 'browser', format: 'cjs', target: 'es2022',
  bundle: true, write: false, charset: 'utf8',
  external: ['react', 'react/jsx-runtime', '@deepseek-ai/*'],
  banner: { js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(name)}, factory(require) {
    const module = { exports: {} }, exports = module.exports` },
  footer: { js: 'return module.exports\n}})' },
})
const bytes = outputFiles[0].contents
if (process.argv.includes('--check')) {
  if (!(await readFile('client.js')).equals(bytes)) throw new Error('Stale client.js. Run npm run build.')
} else {
  await writeFile('client.js', bytes)
}
