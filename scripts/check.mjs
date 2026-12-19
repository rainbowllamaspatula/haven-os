#!/usr/bin/env node
/**
 * Haven OS: every check the repo has, in one command: `npm run check`.
 *
 * It runs every step even after one fails, so one run tells you everything
 * that is wrong, then prints a plain summary. Green means go.
 *
 * It never installs anything. A folder whose packages aren't installed FAILS
 * with the command to run, rather than being skipped: a check that quietly
 * skips is how things rot.
 *
 *   npm run check               every step
 *   npm run check -- backend    only steps whose name contains "backend"
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Writes are POST with a sub-path (`/item/{id}/delete`): the Worker lets no
 * other verb in from the local sandbox. One check for another verb is right
 * and stays: /mcp refusing the DELETE its protocol allows for.
 */
const WRITE_VERB_ROUTES_KNOWN = 1;

/**
 * Where the house is (its timezone, how it writes dates, its money) is set in
 * the Fuse Box and worked out in shared/place.ts. Nothing else may write it
 * down. These may, and say why:
 */
const MAY_NAME_THE_PLACE = {
	"shared/place.ts": "where it's worked out",
	"backend/src/identity.ts": "the example the Identity panel shows",
};

const typecheck = (dir, cmd = "npx tsc --noEmit") => ({ name: `${dir} · typecheck`, dir, cmd });
const tests = (dir, cmd) => ({ name: `${dir} · tests`, dir, cmd });

const STEPS = [
	typecheck("backend"),
	tests("backend", "npx vitest run"),
	{ name: "backend · writes are POST", dir: "backend", check: writeVerbs },
	{ name: "shared · one place for the place", dir: "backend", check: onePlace },
	typecheck("frontend", "npx tsc -b"),
	tests("frontend", "npm run --silent test"),
	{ name: "frontend · lint", dir: "frontend", lint: true },
	// The build has rules of its own: the Fuse Box stays out of what the phone keeps.
	{ name: "frontend · builds", dir: "frontend", cmd: "npx vite build --logLevel error" },
	typecheck("supabase/test", "npm run --silent typecheck"),
	tests("supabase/test", "npm run --silent test"),
	{ name: "connect · tests", dir: "backend", cmd: "node --test ../connect/connect.test.js" },
	{ name: "scripts · building a house", dir: "backend", cmd: "node --test ../scripts/house/settings.test.mjs" },
];

const run = (dir, cmd) => {
	const r = spawnSync(cmd, { cwd: path.join(ROOT, dir), shell: true, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
	return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};

/** The linter: one error fails. Counted from eslint's own JSON. */
function lint(dir) {
	const r = spawnSync("npx eslint . --format json", { cwd: path.join(ROOT, dir), shell: true, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
	let files;
	try {
		files = JSON.parse(r.stdout);
	} catch {
		return { ok: false, out: `eslint didn't give a readable report.\n${r.stdout ?? ""}${r.stderr ?? ""}` };
	}
	const errors = files.reduce((n, f) => n + f.errorCount, 0);
	if (errors > 0) {
		const where = files
			.filter((f) => f.errorCount > 0)
			.map((f) => `  ${String(f.errorCount).padStart(3)}  ${path.relative(path.join(ROOT, dir), f.filePath)}`)
			.join("\n");
		return {
			ok: false,
			out: `${errors} lint error${errors === 1 ? "" : "s"}.\nErrors by file:\n${where}\nRun \`npm run lint\` in ${dir} to see them.`,
		};
	}
	return { ok: true, out: "", note: "no lint errors" };
}

/** Counts the Worker's PUT / PATCH / DELETE route checks, held to the ratchet. */
function writeVerbs(dir) {
	const found = sources(path.join(ROOT, dir, "src"))
		.map((f) => ({ f, n: (readFileSync(f, "utf8").match(/method\s*[!=]==\s*"(PUT|PATCH|DELETE)"/g) ?? []).length }))
		.filter((x) => x.n > 0);
	const total = found.reduce((n, x) => n + x.n, 0);
	if (total > WRITE_VERB_ROUTES_KNOWN) {
		const where = found.map((x) => `  ${String(x.n).padStart(3)}  ${path.relative(path.join(ROOT, dir), x.f)}`).join("\n");
		return {
			ok: false,
			out: [
				`${total} checks for PUT, PATCH or DELETE — ${total - WRITE_VERB_ROUTES_KNOWN} more than the ${WRITE_VERB_ROUTES_KNOWN} that belongs.`,
				"Writes are POST: give the new route a POST with a sub-path, like /item/{id}/delete.",
				"By file:",
				where,
			].join("\n"),
		};
	}
	const note =
		total < WRITE_VERB_ROUTES_KNOWN
			? `${total} old-style routes, down from ${WRITE_VERB_ROUTES_KNOWN} — lower WRITE_VERB_ROUTES_KNOWN in scripts/check.mjs to ${total}`
			: "none written any other way";
	return { ok: true, out: "", note };
}

/** Every .ts and .tsx file under a folder. */
const sources = (dir) =>
	readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const at = path.join(dir, e.name);
		return e.isDirectory() ? sources(at) : /\.tsx?$/.test(e.name) ? [at] : [];
	});

/** Looks for a timezone, its offset, a locale or a currency written into the code. Comments don't count. */
function onePlace() {
	// 'Europe/London', '+01:00', 'GBP': anyone's. (A locale may be named, for a fixed shape like "14:05".)
	const written = /['"`](?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[A-Z]|['"`][+-]\d\d:[03]0['"`]|\d[+-]\d\d:[03]0['"`]|['"`](?:USD|GBP|EUR|JPY|CAD|NZD)['"`]/;
	const found = ["backend/src", "frontend/src", "shared"]
		.flatMap((dir) => sources(path.join(ROOT, dir)))
		.flatMap((file) => {
			const name = path.relative(ROOT, file).replaceAll("\\", "/");
			if (name in MAY_NAME_THE_PLACE) return [];
			// Blank the comments but keep the line breaks, so the line numbers hold.
			const code = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, "")).replace(/(^|\s)\/\/.*$/gm, "");
			return code.split("\n").flatMap((line, i) => (written.test(line) ? [`  ${name}:${i + 1}  ${line.trim().slice(0, 100)}`] : []));
		});
	if (found.length) return { ok: false, out: ["The house's timezone, locale or currency is written into the code. Ask shared/place.ts instead.", ...found].join("\n") };
	return { ok: true, out: "" };
}

const only = process.argv.slice(2).filter((a) => !a.startsWith("-"));
const steps = only.length ? STEPS.filter((s) => only.some((o) => s.name.includes(o))) : STEPS;
if (steps.length === 0) {
	console.error(`No check matches "${only.join(" ")}". Names: ${STEPS.map((s) => s.name).join(", ")}`);
	process.exit(2);
}

console.log(`Haven OS check — ${steps.length} step${steps.length === 1 ? "" : "s"}\n`);
const failed = [];
const started = Date.now();
for (const step of steps) {
	const t0 = Date.now();
	// A live "working on…" line in a terminal; in a log, just the result.
	const live = process.stdout.isTTY;
	if (live) process.stdout.write(`  …  ${step.name}`);
	let result;
	if (!existsSync(path.join(ROOT, step.dir, "node_modules"))) {
		result = { ok: false, out: `${step.dir} has no packages installed. Run:  cd ${step.dir} && npm ci` };
	} else {
		result = step.lint ? lint(step.dir) : step.check ? step.check(step.dir) : run(step.dir, step.cmd);
	}
	const secs = `${Math.round((Date.now() - t0) / 1000)}s`;
	const line = `  ${result.ok ? "✓" : "✗"}  ${step.name.padEnd(38)} ${secs.padStart(4)}${result.note ? `   ${result.note}` : ""}`;
	process.stdout.write(`${live ? "\r" : ""}${line}\n`);
	if (!result.ok) failed.push({ step, out: result.out });
}

const took = `${Math.round((Date.now() - started) / 1000)}s`;
if (failed.length === 0) {
	console.log(`\nAll ${steps.length} checks passed in ${took}. Green means go.`);
	process.exit(0);
}

for (const { step, out } of failed) {
	const tail = out.trimEnd().split(/\r?\n/).slice(-40).join("\n");
	console.log(`\n── ${step.name} failed ${"─".repeat(Math.max(0, 50 - step.name.length))}\n${tail}`);
}
console.log(`\n${failed.length} of ${steps.length} checks failed (${took}): ${failed.map((f) => f.step.name).join(", ")}`);
process.exit(1);
