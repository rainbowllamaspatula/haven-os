import { afterEach, describe, expect, it, vi } from "vitest";
import { mcpAddress, pingMcp } from "../src/mcp";
import { HEARTH_KEYS } from "../src/hearth-keys";

// The Bug Catcher's "HA MCP returning 405 in the Fuse Box": Home Assistant takes MCP
// calls at /api/mcp. Anywhere else, a POST is refused with 405 Method Not Allowed,
// which is what an owner got for pasting their Home Assistant's own address.
function pretendHomeAssistant() {
	const asked: string[] = [];
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		asked.push(`${init?.method ?? "GET"} ${url.pathname}`);
		if (url.pathname !== "/api/mcp") return new Response("405: Method Not Allowed", { status: 405 });
		const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
		if (body.method === "initialize") return Response.json({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18", capabilities: {} } });
		return new Response(null, { status: 202 });
	});
	return asked;
}
afterEach(() => vi.unstubAllGlobals());

describe("the Home Assistant address an owner pastes", () => {
	it("gets /api/mcp when it's only the house's own address", () => {
		expect(mcpAddress("https://home.example.test")).toBe("https://home.example.test/api/mcp");
		expect(mcpAddress("  https://home.example.test/  ")).toBe("https://home.example.test/api/mcp");
		expect(mcpAddress("http://homeassistant.local:8123")).toBe("http://homeassistant.local:8123/api/mcp");
	});

	it("is left exactly as it is when it already says where (ours, and the add-on's private paths)", () => {
		for (const as of ["https://home.example.test/api/mcp", "https://home.example.test/api/mcp/assist", "https://home.example.test/private_abc123", "not a web address"]) expect(mcpAddress(as)).toBe(as);
	});

	it("is tidied when it's saved in the Fuse Box, and the token isn't", () => {
		const [url, token] = HEARTH_KEYS;
		expect(url.tidy?.("https://home.example.test")).toBe("https://home.example.test/api/mcp");
		expect(token.tidy).toBeUndefined();
	});

	it("answers the handshake once it's been given the path", async () => {
		const asked = pretendHomeAssistant();
		const said = await pingMcp({ label: "Home Assistant", url: mcpAddress("https://home.example.test"), token: "made-up" });
		expect(said.ok).toBe(true);
		expect(asked[0]).toBe("POST /api/mcp");
	});

	it("says what's wrong with an address that answers 405, instead of the bare number", async () => {
		pretendHomeAssistant();
		const said = await pingMcp({ label: "Home Assistant", url: "https://home.example.test/mcp_server/sse", token: "made-up" });
		expect(said.ok).toBe(false);
		expect(said.detail).toContain("/api/mcp");
		expect(said.detail).toContain("Settings");
	});
});
