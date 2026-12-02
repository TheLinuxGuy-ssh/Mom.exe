/// <reference types="vitest/config" />
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [tailwindcss(), sveltekit()],
	test: {
		include: ['src/**/*.test.ts'],
		// The edge function imports zod from a URL, which only Deno understands. The edge function
		// test runs the real handler under Node, so that one specifier is pointed at the npm copy.
		alias: { 'https://esm.sh/zod@3': 'zod' }
	}
});
