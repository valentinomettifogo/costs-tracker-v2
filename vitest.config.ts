import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// No SvelteKit plugin: it would need the real environment variables. The tests
// cover pure logic, so the $env modules are replaced with empty values.
const emptyEnv = fileURLToPath(new URL('./tests/emptyEnv.ts', import.meta.url));

export default defineConfig({
	resolve: {
		alias: { '$env/dynamic/private': emptyEnv, '$env/static/public': emptyEnv }
	},
	test: { include: ['tests/**/*.test.ts'] }
});
