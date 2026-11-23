import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Las pruebas E2E levantan su propia API en otro puerto.
const apiTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:4000'

/**
 * Consola de plataforma (plan SaaS F5): una app aparte de la de las empresas,
 * con su propio puerto. Solo habla con `/platform/v1`, que tiene su propia
 * cookie; nunca con `/api/v1`.
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: Number(process.env.CONSOLE_PORT ?? 5175),
    strictPort: true,
    proxy: {
      '/platform': { target: apiTarget, changeOrigin: true },
    },
  },
})
