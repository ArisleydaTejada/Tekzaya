import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Las pruebas E2E levantan su propia API, sobre una base aparte, en otro puerto.
const apiTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:4000'

/**
 * `changeOrigin` reescribe el Host hacia la API, y con él se perdería la empresa
 * de `acme.localhost:5173`. Se reenvía como `X-Tenant` (plan SaaS §2.2); sin
 * subdominio, la API usa DEV_TENANT.
 */
function forwardTenant(
  proxyReq: { setHeader(name: string, value: string): void },
  req: { headers: { host?: string } },
) {
  const sub = req.headers.host?.split(':')[0]?.match(/^([a-z0-9-]+)\.localhost$/i)?.[1]

  if (sub) proxyReq.setHeader('X-Tenant', sub.toLowerCase())
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // El navegador llama siempre a rutas relativas /api/**; el proxy evita CORS
    // en desarrollo y deja la misma URL lista para producción.
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
        configure: (proxy) => proxy.on('proxyReq', forwardTenant),
      },
      // El socket necesita `ws: true`: sin él el proxy reenvía el sondeo HTTP pero
      // no deja pasar la actualización a websocket, y la conexión se queda colgada.
      '/socket.io': {
        target: apiTarget,
        ws: true,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('proxyReq', forwardTenant)
          proxy.on('proxyReqWs', forwardTenant)
        },
      },
    },
  },
})
