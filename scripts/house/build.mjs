#!/usr/bin/env node
/**
 * The second half of building a house (the first is ../house.mjs): builds this
 * copy of Haven, then writes the settings it's deployed with. Those are this
 * release's, with the house's own name, buckets, key store and address put in.
 *
 *   node scripts/house/build.mjs <the house's own folder>
 */
import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deploySettings, readJsonc } from "./settings.mjs";

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const HOUSE = path.resolve(process.argv[2] ?? "");

try {
	const { version } = JSON.parse(readFileSync(path.join(HERE, "package.json"), "utf8"));
	// Settings first: if the house is missing something, say so before the slow part.
	const read = (dir) => readJsonc(readFileSync(path.join(dir, "wrangler.jsonc"), "utf8"));
	const settings = deploySettings(read(HERE), read(HOUSE), {
		HAVEN_VERSION: version,
		// How the house finds this build again, to ask for another (backend/src/house-updates.ts).
		HAVEN_BUILD: process.env.WORKERS_CI_BUILD_UUID ?? "",
		HAVEN_BRANCH: process.env.WORKERS_CI_BRANCH ?? "",
	});

	const run = (cmd, dir) => {
		try {
			execSync(cmd, { cwd: path.join(HERE, dir), stdio: "inherit" });
		} catch {
			throw new Error(`\`${cmd}\` in ${dir} failed.`);
		}
	};
	run("npm ci", "frontend");
	run("npm run build", "frontend");
	run("npm ci", "backend");

	// Wrangler looks here for settings a build has written, and uses them instead of wrangler.jsonc.
	writeFileSync(path.join(HERE, "deploy.json"), `${JSON.stringify(settings, null, "\t")}\n`);
	const pointer = path.join(HOUSE, ".wrangler/deploy");
	mkdirSync(pointer, { recursive: true });
	writeFileSync(path.join(pointer, "config.json"), JSON.stringify({ configPath: path.relative(pointer, path.join(HERE, "deploy.json")).replaceAll("\\", "/") }));
	console.log(`haven: ready, ${version} as ${settings.name}`);
} catch (err) {
	console.error(`haven stopped: ${err.message}`);
	process.exit(1);
}
