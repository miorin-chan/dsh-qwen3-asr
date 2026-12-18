import { readFile, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: ['panel.js'], platform: 'browser', format: 'iife', target: 'es2022',
  bundle: true, write: false, charset: 'utf8',
})
const bytes = outputFiles[0].contents
if (process.argv.includes('--check')) {
  if (!(await readFile('client.js')).equals(bytes)) throw new Error('Stale client.js. Run npm run build.')
} else {
  await writeFile('client.js', bytes)
}
