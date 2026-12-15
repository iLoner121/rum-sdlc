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

async function compile(target, check) {
  if (target !== 'local' && target !== 'pages') throw new Error('Expected local or pages')
  const local = target === 'local'
  const licenses = await Promise.all(['preact/LICENSE', 'marked/LICENSE.md'].map(async path =>
    (await readFile(resolve(root, '../node_modules', path), 'utf8')).trim().replaceAll('*/', '* /')))
  const output = await build({
    absWorkingDir: root, entryPoints: ['src/' + target + '.tsx'], outfile: 'app.js',
    format: 'esm', bundle: true, minify: true, write: false, metafile: true, target: 'es2022',
    charset: 'utf8', legalComments: 'inline', footer: { js: '/*!\n' + licenses.join('\n\n') + '\n*/' },
  })
  const files = new Map(output.outputFiles.map(file => [basename(file.path), file.text]))
  const asset = name => readFile(resolve(root, 'static', name), 'utf8')
  files.set('index.html', (await asset('index.html'))
    .replace('{{connect}}', local ? "'self'" : 'https://api.github.com')
    .replace('  {{manifest}}\n', local ? '' : '  <link rel="manifest" href="./manifest.webmanifest">\n'))
  files.set('icon.svg', await asset('icon.svg'))
  const inputs = Object.keys(output.metafile.inputs)
  if (local) {
    if (inputs.some(path => /sdk\/src\/github|src\/(pages|connection|session|remember)\./.test(path))) {
      throw new Error('Browser credential flow found in local build')
    }
  } else {
    files.set('manifest.webmanifest', await asset('manifest.webmanifest'))
    auditPages(files, inputs)
  }

  const directory = resolve(root, local ? '../../internal/webui/assets' : 'dist')
  if (!check) await mkdir(directory, {recursive: true})
  for (const file of await readdir(directory, {withFileTypes: true})) {
    if (!file.isFile() || !files.has(file.name)) throw new Error('Unexpected output: ' + file.name)
  }
  for (const [name, data] of files) {
    const path = resolve(directory, name)
    if (!check) await writeFile(path, data)
    else if (await readFile(path, 'utf8') !== data) {
      throw new Error('Outdated ' + name + '. Run npm run build:' + target)
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await compile(process.argv[2] ?? 'pages', process.argv[3] === '--check')
}
