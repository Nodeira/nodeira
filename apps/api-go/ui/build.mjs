import {build} from 'esbuild'
await build({
  entryPoints:['src/index.tsx'], outfile:'../web/ui.js', bundle:true, format:'esm',
  target:'es2022', minify:true, legalComments:'eof', jsx:'automatic',
  define:{'process.env.NODE_ENV':'"production"'}
})
