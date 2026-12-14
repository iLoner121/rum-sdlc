import { build } from 'esbuild'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))

export function auditPages(files, inputs) {
  if (inputs.some(path => /(?:^|\/)local(?:\/|\.)|\/(?:golden|test|fixtures)\//.test(path))) {
    throw new Error('Unexpected local or test dependency in Pages')
  }
  for (const [name, data] of files) {
    if (/127\.0\.0\.1|localhost|\/api\/v1\/|github_pat_|gh[pousr]_[\w]{20,}|-----BEGIN .*PRIVATE KEY-----|P-[a-f0-9]{32}|T-\d{8}-[a-f\d]{8}|["']history["']\s*:\s*\[\s*\{/.test(data)) {
      throw new Error('Local endpoint, credential or project snapshot found in ' + name)
    }
  }
}

async function compile() {
  const output = await build({
    absWorkingDir: root, entryPoints: ['src/pages.tsx'], outfile: 'app.js',
    format: 'esm', bundle: true, minify: true, write: false, metafile: true, target: 'es2022',
    charset: 'utf8', legalComments: 'inline',
  })
  const files = new Map(output.outputFiles.map(file => [basename(file.path), file.text]))
  for (const name of ['index.html', 'icon.svg', 'manifest.webmanifest']) {
    files.set(name, await readFile(resolve(root, 'static', name), 'utf8'))
  }
  auditPages(files, Object.keys(output.metafile.inputs))
  const directory = resolve(root, 'dist')
  await mkdir(directory, {recursive: true})
  for (const name of await readdir(directory)) {
    if (!files.has(name)) throw new Error('Unexpected file in Pages output: ' + name)
  }
  for (const [name, data] of files) await writeFile(resolve(directory, name), data)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await compile()
