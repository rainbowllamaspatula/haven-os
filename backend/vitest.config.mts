import { defineWorkersConfig } from "@cloudflare/vitest-pool-workers/config";

export default defineWorkersConfig({
	test: {
		setupFiles: ["./test/at-home.ts"],
		poolOptions: {
			workers: {
				// One Worker runs every test file in turn. The default starts a whole
				// Worker per file, all at once: 88 files was 88 processes and 13 GB,
				// which GitHub's 8 GB machine can't hold. This is quicker too.
				singleWorker: true,
				wrangler: { configPath: "./wrangler.jsonc" },
				// The pool also reads .dev.vars, which holds the REAL database key on
				// your own machine and doesn't exist on GitHub. These made-up values win
				// over it, so the tests see the same house everywhere, and no test
				// can reach the live database.
				miniflare: {
					bindings: {
						ENVIRONMENT: "development",
						SUPABASE_URL: "https://supabase.test",
						SUPABASE_SERVICE_ROLE_KEY: "made-up-for-tests",
					},
				},
			},
		},
	},
});
