/**
 * The address of somebody else's AI service, as its owner pasted it. The house
 * sends a key and private conversations there, so it has to be https, and a
 * real place on the internet: the house lives at Cloudflare, and can't reach
 * anything at home. It's checked when it's saved, and again whenever it's used.
 */
export type Address = { ok: true; base: string } | { ok: false; why: string };

const EXAMPLE = "It looks like https://api.example.com/v1.";
const AT_HOME = /(^|\.)(localhost|local|internal|intranet|lan|home|arpa|test|invalid|example|onion)$/i;

export function serviceAddress(typed: unknown): Address {
	const no = (why: string): Address => ({ ok: false, why });
	if (typeof typed !== "string" || !typed.trim()) return no(`Paste the service's address. ${EXAMPLE}`);
	let url: URL;
	try {
		url = new URL(typed.trim());
	} catch {
		return no(`That isn't an address. ${EXAMPLE}`);
	}
	if (url.protocol !== "https:") return no("The address has to start with https://, so nobody on the way can read what's sent.");
	if (url.username || url.password) return no("Leave the name and password out of the address. The key has its own box.");
	const host = url.hostname.replace(/\.$/, "");
	// Numbers instead of a name: at home, or somewhere that can't show who it is.
	if (/^[\d.]+$/.test(host) || host.startsWith("[") || !host.includes(".") || AT_HOME.test(host)) return no("The house can't reach an address on a home network. It needs a public one, with a name.");
	// People copy the whole line from the service's page.
	const path = url.pathname.replace(/\/+$/, "").replace(/\/chat\/completions$/i, "").replace(/\/+$/, "");
	return { ok: true, base: `https://${host}${url.port ? `:${url.port}` : ""}${path}` };
}
