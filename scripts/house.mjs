#!/usr/bin/env node
/**
 * Builds a house. Cloudflare runs this each time (`npm run build`).
 *
 * The code comes from Haven's newest release, not from the house's own copy of
 * this repo, so a house updates by being built again. Its own copy is used only
 * when it's newer than any release.
 *
 * Every house keeps the copy of this file it was made with, so it does as little
 * as it can: find the release, unpack it in .haven/, and hand over to the
 * release's own scripts/house/build.mjs. Anything that might change goes there.
 *
 * If anything goes wrong it stops. A build that stops deploys nothing, so the
 * house stays as it was.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const HAVEN = process.env.HAVEN_HOME || "https://github.com/rainbowllamaspatula/haven-os";
const HOUSE = process.cwd();
const OUT = path.join(HOUSE, ".haven");

const numbers = (v) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v ?? "")?.slice(1).map(Number);
const newer = (a, b) => {
	const [x, y] = [numbers(a), numbers(b)];
	if (!x || !y) return !!x;
	const i = x.findIndex((n, at) => n !== y[at]);
	return i >= 0 && x[i] > y[i];
};

/** GitHub sends /releases/latest on to the newest release, or to the empty list when there's none. */
async function newestRelease() {
	const res = await fetch(`${HAVEN}/releases/latest`, { redirect: "manual" });
	const to = res.headers.get("location") ?? "";
	const tag = /\/releases\/tag\/(v\d+\.\d+\.\d+)$/.exec(to)?.[1];
	if (tag) return tag;
	if (res.status === 302 && /\/releases\/?$/.test(to)) return null;
	throw new Error(`GitHub didn't say what Haven's newest release is (it answered ${res.status}).`);
}

try {
	const own = existsSync(path.join(HOUSE, "scripts/house/build.mjs")) ? JSON.parse(readFileSync(path.join(HOUSE, "package.json"), "utf8")).version : null;
	const tag = await newestRelease();
	const useOwn = own && (!tag || newer(own, tag));
	if (!useOwn && !tag) throw new Error("Haven has no release to build.");

	rmSync(OUT, { recursive: true, force: true });
	mkdirSync(OUT);
	if (useOwn) {
		console.log(`haven: building this house's own copy, ${own}`);
		const skip = new Set([".git", ".haven", ".wrangler", "node_modules", "dist"]);
		for (const name of readdirSync(HOUSE)) if (!skip.has(name)) cpSync(path.join(HOUSE, name), path.join(OUT, name), { recursive: true, filter: (f) => !skip.has(path.basename(f)) });
	} else {
		console.log(`haven: building Haven ${tag}`);
		const res = await fetch(`${HAVEN}/archive/refs/tags/${tag}.tar.gz`);
		if (!res.ok) throw new Error(`GitHub wouldn't hand over ${tag} (it answered ${res.status}).`);
		writeFileSync(path.join(OUT, "haven.tar.gz"), Buffer.from(await res.arrayBuffer()));
		execFileSync("tar", ["-xzf", "haven.tar.gz", "--strip-components=1"], { cwd: OUT, stdio: "inherit" });
	}
	const build = path.join(OUT, "scripts/house/build.mjs");
	if (!existsSync(build)) throw new Error(`Haven ${tag ?? own} is from before houses could build themselves.`);
	execFileSync(process.execPath, [build, HOUSE], { cwd: OUT, stdio: "inherit" });
} catch (err) {
	// The Updates page looks for this line, to say why.
	console.error(`haven stopped: ${err.status ? "the build didn't finish." : err.message}`);
	process.exit(1);
}
