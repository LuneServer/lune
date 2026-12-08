# Lune Web (`web/`)

Official React 19 + TypeScript + Vite + Tailwind CSS v4 web client and admin console for Lune. Compiles to a static bundle (`dist/`) served directly by the Go server (`LUNE_WEB_DIR`)—no Node.js runtime is used in production.

## Development

```bash
# Install dependencies
npm ci

# Start Vite dev server on http://localhost:5173 (proxies /api and /stream to http://localhost:5863)
npm run dev

# Typecheck and build production static bundle to web/dist/
npm run build
```

See the root [README.md](../README.md), [LICENSE](../LICENSE), and [THIRD_PARTY_LICENSES.md](../THIRD_PARTY_LICENSES.md) for project overview and licensing.
