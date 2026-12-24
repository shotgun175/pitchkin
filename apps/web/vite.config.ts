import process from 'node:process';
import adapter from '@sveltejs/adapter-static';
import { sveltekit, type Config } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import { cspDirectives } from './config/csp.ts';
import { compileTime, flavorFrom } from './config/flavor.ts';
import { tokensPlugin } from './config/tokens-plugin.ts';
import { catalogPlugin } from './src/lib/i18n/catalog-plugin.ts';

const flavor = flavorFrom(process.env);
type Directives = NonNullable<NonNullable<Config['csp']>['directives']>;

export default defineConfig({
  // A data: address would need a hole in the content policy, so every asset stays a file.
  build: { assetsInlineLimit: 0, target: ['safari16.4', 'chrome111'] },
  define: compileTime(flavor),
  // Passkeys and the Worker know the app by this one address. The proxy leaves Host and Origin alone.
  server: {
    host: 'localhost',
    port: 5173,
    strictPort: true,
    proxy: { '/api': 'http://localhost:8787' },
  },
  plugins: [
    catalogPlugin({ pseudo: flavor.pseudo }),
    tokensPlugin(),
    sveltekit({
      adapter: adapter({
        pages: flavor.outDir,
        assets: flavor.outDir,
        fallback: 'index.html',
        strict: true,
      }),
      paths: { relative: false },
      csp: { mode: 'hash', directives: cspDirectives(flavor) as Directives },
      serviceWorker: { register: !flavor.killSwitch },
      version: { name: flavor.buildId },
    }),
  ],
});
