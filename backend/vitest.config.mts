import { readFileSync } from "node:fs";
import path from "node:path";
import { defineWorkersConfig } from "@cloudflare/vitest-pool-workers/config";

/**
 * A room's database file (supabase/rooms) is bundled into the Worker as text.
 * Wrangler does that by itself. The test pool only finds such files inside this
 * folder, so here they're handed over as code.
 */
const sqlAsText = {
	name: "sql-as-text",
	enforce: "pre" as const,
	resolveId: (id: string, from?: string) => (id.endsWith(".sql") && from ? `${path.resolve(path.dirname(from.split("?")[0]), id).replaceAll("\\", "/")}?text.ts` : null),
	load: (id: string) => (id.endsWith(".sql?text.ts") ? `const text = ${JSON.stringify(readFileSync(id.slice(0, -"?text.ts".length), "utf8"))};\nexport default text;` : null),
};

export default defineWorkersConfig({
	plugins: [sqlAsText],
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
