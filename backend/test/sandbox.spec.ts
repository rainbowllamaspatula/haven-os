import { describe, it, expect } from "vitest";
import { sandboxRefusal } from "../src/sandbox";

// The local sandbox's front door (audit 3.15, 10 Nov 2026). `wrangler dev`
// has no password and talks to the real database, mail and keys; with CORS
// open to every origin, any web page in the same browser could use it. It
// now answers the app and non-browser tools only.

const req = (path: string, headers: Record<string, string> = {}, method = "GET") =>
	new Request(`http://localhost:8787${path}`, { method, headers });

describe("the sandbox answers the app", () => {
	it("the Vite dev server, on localhost or 127.0.0.1", () => {
		expect(sandboxRefusal(req("/api/history", { Origin: "http://localhost:5173" }))).toBeNull();
		expect(sandboxRefusal(req("/api/chat", { Origin: "http://127.0.0.1:5173" }, "POST"))).toBeNull();
	});

	it("its preflight", () => {
		expect(sandboxRefusal(req("/api/chat", { Origin: "http://localhost:5173" }, "OPTIONS"))).toBeNull();
	});

	it("the Worker's own address, when it serves the built frontend", () => {
		expect(sandboxRefusal(req("/api/chat", { Origin: "http://localhost:8787" }, "POST"))).toBeNull();
	});

	it("another Vite port, once it's listed in DEV_ALLOWED_ORIGINS", () => {
		const other = req("/api/history", { Origin: "http://localhost:5174" });
		expect(sandboxRefusal(other)).toContain("DEV_ALLOWED_ORIGINS");
		expect(sandboxRefusal(other, "http://localhost:5174")).toBeNull();
		expect(sandboxRefusal(other, " http://localhost:9999 , http://localhost:5174/ ")).toBeNull();
	});
});

describe("the sandbox answers tools that aren't web pages", () => {
	it("curl, the test runner, an MCP client: no Origin at all", () => {
		expect(sandboxRefusal(req("/api/history"))).toBeNull();
		expect(sandboxRefusal(req("/mcp", {}, "POST"))).toBeNull();
	});

	it("a same-origin or same-site GET, which browsers send without an Origin", () => {
		expect(sandboxRefusal(req("/api/history", { "Sec-Fetch-Site": "same-origin" }))).toBeNull();
		expect(sandboxRefusal(req("/api/history", { "Sec-Fetch-Site": "same-site" }))).toBeNull();
	});
});

describe("the sandbox refuses every other web page", () => {
	it("a foreign site reading mail or memories", () => {
		const why = sandboxRefusal(req("/api/postbox/messages", { Origin: "https://evil.example" }));
		expect(why).toContain("only answers the app at http://localhost:5173");
		expect(why).toContain("https://evil.example");
	});

	it("a foreign site's POST — refused outright, since CORS alone would still let it run", () => {
		expect(sandboxRefusal(req("/api/postbox/send", { Origin: "https://evil.example", "Content-Type": "text/plain" }, "POST"))).not.toBeNull();
	});

	it("a foreign site's preflight", () => {
		expect(sandboxRefusal(req("/api/chat", { Origin: "https://evil.example" }, "OPTIONS"))).not.toBeNull();
	});

	it("a sandboxed frame or a local file (Origin: null)", () => {
		expect(sandboxRefusal(req("/api/history", { Origin: "null" }))).not.toBeNull();
	});

	it("another dev server on this machine", () => {
		expect(sandboxRefusal(req("/api/history", { Origin: "http://localhost:3000" }))).not.toBeNull();
	});

	it("a lookalike of the Vite address", () => {
		expect(sandboxRefusal(req("/api/history", { Origin: "http://localhost:5173.evil.example" }))).not.toBeNull();
		expect(sandboxRefusal(req("/api/history", { Origin: "https://localhost:5173" }))).not.toBeNull();
	});

	it("a foreign page's <img> or link pointed at the API (no Origin, but cross-site)", () => {
		expect(sandboxRefusal(req("/api/history", { "Sec-Fetch-Site": "cross-site" }))).not.toBeNull();
	});

	it("the /mcp door too", () => {
		expect(sandboxRefusal(req("/mcp", { Origin: "https://evil.example" }, "POST"))).not.toBeNull();
	});
});

describe("what the door doesn't guard", () => {
	it("static assets, which carry nothing private", () => {
		expect(sandboxRefusal(req("/", { Origin: "https://evil.example" }))).toBeNull();
		expect(sandboxRefusal(req("/assets/index.js", { "Sec-Fetch-Site": "cross-site" }))).toBeNull();
	});
});
