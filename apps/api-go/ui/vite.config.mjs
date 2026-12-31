import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
const path = name => fileURLToPath(new URL(name,import.meta.url))
const plugin = name => JSON.parse(readFileSync(path('../../../packages/plugin-spec/bundled/'+name+'.json')))
export default defineConfig({
  root:path('../web/'),
  cacheDir:path('node_modules/.vite'),
  publicDir:false,
  server:{fs:{allow:[path('../web/'), path('./'), path('../../../packages/design-spec/')]}},
  resolve:{alias:[
    {find:"/preview.js",replacement:path("src/preview.ts")},
    {find:/^\.\/ui\.js$/,replacement:path('src/index.tsx')},
    {find:/^\.\/bundled\.js$/,replacement:'virtual:bundled'}
  ]},
  plugins:[{
    name:'nodeira-preview',
    resolveId(id){if(id==='virtual:bundled')return '\0'+id},
    load(id){if(id==='\0virtual:bundled')return 'export default '+JSON.stringify([plugin('journal'),plugin('habits')])},
    transformIndexHtml(html){return html.replace('<link rel="stylesheet" href="/ui.css">','').replace('<html lang="en">','<html lang="en" data-preview="local">')},
    configureServer(server){
      server.middlewares.use((req,res,next)=>{
        if(req.url.startsWith('/v3/')){res.writeHead(403);res.end('Local design preview');return}
        next()
      })
    }
  }]
})
