import { defineConfig } from 'vite'
import { execSync } from 'node:child_process'

let commit = 'dev'
try { commit = execSync('git rev-parse --short HEAD').toString().trim() } catch { /* sin git */ }

export default defineConfig({
  base: './',
  // `static` y no `public`: el .gitignore del repo ignora `public`.
  publicDir: 'static',
  build: { target: 'es2022' },
  plugins: [{
    name: 'commit-meta',
    transformIndexHtml: (html) => html.replace('</head>', `  <meta name="commit" content="${commit}" />\n</head>`)
  }]
})
