/**
 * Builds Replay as an uploaded plugin bundle for CloudTAK 14.2+ (web and the iOS/Android
 * apps): one ES module, dist-bundle/index.js. CloudTAK supplies vue, vue-router and
 * @tak-ps/vue-tabler through globalThis.__CLOUDTAK__; everything else is bundled in.
 * `npm run bundle` then packs release/replay-<version>.tar.gz (scripts/bundle.mjs).
 */
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';
import cssInjectedByJsPlugin from 'vite-plugin-css-injected-by-js';

const SRC = resolve(import.meta.dirname, 'plugin');
const HOST = ['vue', 'vue-router', '@tak-ps/vue-tabler'];
const require = createRequire(import.meta.url);

function sources(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) sources(p, out);
        else if (/\.(ts|vue)$/.test(name)) out.push(p);
    }
    return out;
}

/** Names the plugin imports from @tak-ps/vue-tabler (it has too many exports to list them all). */
function tablerNames(): string[] {
    const names = new Set<string>();
    const re = /import\s*\{([^}]*)\}\s*from\s*['"]@tak-ps\/vue-tabler['"]/g;
    for (const file of sources(SRC)) {
        for (const m of readFileSync(file, 'utf8').matchAll(re)) {
            for (const part of m[1].split(',')) {
                const n = part.trim().split(/\s+as\s+/)[0].replace(/^type\s+/, '');
                if (n) names.add(n);
            }
        }
    }
    return [...names];
}

/** vue, vue-router and @tak-ps/vue-tabler come from CloudTAK at run time, never bundled. */
function hostModules(): Plugin {
    return {
        name: 'cloudtak-host-modules',
        enforce: 'pre',
        resolveId(id) {
            return HOST.includes(id) ? `\0host:${id}` : null;
        },
        load(id) {
            if (!id.startsWith('\0host:')) return null;
            const mod = id.slice('\0host:'.length);
            // Compiled .vue files import many helpers from vue and vue-router, so pass every export through.
            const names = mod === '@tak-ps/vue-tabler'
                ? tablerNames()
                : Object.keys(require(mod)).filter((n) => /^[A-Za-z_$][\w$]*$/.test(n) && n !== 'default');
            return [
                `const m = globalThis.__CLOUDTAK__?.[${JSON.stringify(mod)}];`,
                `if (!m) throw new Error('CloudTAK did not provide ${mod}');`,
                ...names.map((n) => `export const ${n} = m.${n};`),
                'export default m;',
            ].join('\n');
        },
    };
}

export default defineConfig({
    plugins: [hostModules(), vue(), cssInjectedByJsPlugin()],
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
        outDir: 'dist-bundle',
        emptyOutDir: true,
        target: 'es2022',
        cssCodeSplit: false,
        lib: {
            entry: resolve(SRC, 'index.ts'),
            formats: ['es'],
            fileName: () => 'index.js',
        },
        rollupOptions: {
            output: { codeSplitting: false },
        },
    },
});
