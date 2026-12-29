import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// The desktop loader supplies React, its JSX runtime and the DSH controls. Only
// the shared settings layout and this plugin's code belong in the artifact.
const { name } = JSON.parse(await readFile('package.json', 'utf8'))
const clientResult = await build({
  entryPoints: ['panel.js'], platform: 'browser', format: 'cjs', target: 'es2022',
  bundle: true, write: false, charset: 'utf8',
  external: ['react', 'react/jsx-runtime', '@deepseek-ai/*'],
  banner: { js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(name)}, factory(require) {
    const module = { exports: {} }, exports = module.exports` },
  footer: { js: 'return module.exports\n}})' },
})

const transcribeEntry = fileURLToPath(import.meta.resolve('transcribe-cpp'))
const transcribePkg = JSON.parse(await readFile(join(dirname(transcribeEntry), '..', 'package.json'), 'utf8'))
const transcribeCppVersion = transcribePkg.version
if (typeof transcribeCppVersion !== 'string' || !transcribeCppVersion) {
  throw new Error('transcribe-cpp package.json is missing a valid version')
}
const inlineTranscribeVersion = {
  name: 'inline-transcribe-cpp-version',
  setup(b) {
    b.onLoad({ filter: /transcribe-cpp[\\/]+dist[\\/]+version\.js$/ }, async ({ path }) => {
      const source = await readFile(path, 'utf8')
      const patched = source.replace(
        /function readPackageVersion\(\)\s*\{[\s\S]*?\n\}/,
        `function readPackageVersion() { return ${JSON.stringify(transcribeCppVersion)}; }`,
      )
      if (patched === source) throw new Error(`Failed to inline version in ${path}`)
      return { contents: patched, loader: 'js' }
    })
  },
}
const ggufResult = await build({
  entryPoints: ['src/transcribe-cpp.js'],
  outfile: 'transcribe-cpp.js',
  platform: 'node',
  format: 'esm',
  target: 'node22',
  bundle: true,
  write: false,
  charset: 'utf8',
  external: ['@koromix/*', '@transcribe-cpp/*'],
  plugins: [inlineTranscribeVersion],
})

const clientBytes = clientResult.outputFiles[0].contents
const ggufBytes = ggufResult.outputFiles[0].contents
if (process.argv.includes('--check')) {
  if (!(await readFile('client.js')).equals(clientBytes)) throw new Error('Stale client.js. Run npm run build.')
  if (!(await readFile('transcribe-cpp.js')).equals(ggufBytes)) throw new Error('Stale transcribe-cpp.js. Run npm run build.')
} else {
  await writeFile('client.js', clientBytes)
  await writeFile('transcribe-cpp.js', ggufBytes)
}
