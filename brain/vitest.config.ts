import { cloudflareTest } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: {
          FRIDAY_TOKEN: 'test-secret-token',
          GROQ_API_KEY: 'test-groq-key',
          GEMINI_API_KEY: 'test-gemini-key',
          NTFY_TOPIC: 'test-ntfy-topic',
        },
      },
    }),
  ],
});
