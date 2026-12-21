// node dev.mjs <tree> <port> <cacheDir> [native]
const [tree, port, cacheDir, native] = process.argv.slice(2)
process.env.VITE_SUPABASE_URL = 'https://qa-supa.invalid'
process.env.VITE_SUPABASE_ANON_KEY = 'qa-dummy-anon'
if (native === 'native') process.env.VITE_NATIVE_APP = '1'
else { process.env.VITE_ASAAS_ENABLED = '1'; process.env.VITE_WOOVI_ENABLED = '1' }
process.chdir(tree)
const { createServer } = await import(tree + '/node_modules/vite/dist/node/index.js')
const server = await createServer({ root: tree, cacheDir, server: { port: +port, strictPort: true, host: '127.0.0.1' } })
await server.listen()
console.log('up', port, native || 'web')
