import { resolve } from 'node:path'
import { defineConfig } from 'vite'

/** The MCP server as one file that plain Node can run, shipped beside the app as `resources/mcp/blaze-mcp.mjs`. */
export default defineConfig({
  resolve: { alias: { '@': resolve(__dirname, 'src') } },
  ssr: { noExternal: true },
  build: {
    ssr: resolve(__dirname, 'electron/mcp/index.ts'),
    outDir: 'out/mcp',
    target: 'node22',
    minify: true,
    rollupOptions: { output: { format: 'es', entryFileNames: 'blaze-mcp.mjs', codeSplitting: false } },
  },
})
