/**
 * Words with names in them: what a tool tells the companion after it has run, the
 * page Claude connects through, and the last-resort error page. They say the names
 * of the house they're in.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { houseName, named, settleHere } from "../src/house-place";
import { handleOAuth } from "../src/mcp-server";
import { doorHouse } from "./door-house";
import { uncaughtResponse } from "../src/uncaught";

const elsewhere = () => settleHere({ house_name: "Linden <House>", companion_name: "Kit", user_name: "Sam", timezone: "Europe/London" }, Infinity);
const page = async (res: Response) => await res.text();
const connect = async () => {
	const { env } = await doorHouse({ "connect.settings": { on: true, change: false, rooms: [], turn: "a-turn" } });
	return await page(await handleOAuth(new Request("https://vale.test/oauth/authorize?response_type=code&client_id=x&code_challenge=y&code_challenge_method=S256&redirect_uri=https%3A%2F%2Fclaude.ai%2Fapi%2Fmcp%2Fauth_callback"), env));
};
const broke = () => page(uncaughtResponse(new Error("boom"), new Request("https://vale.test/"), {}));

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("in our house, word for word as before", () => {
	it("a tool's note", () => {
		expect(named("Tell {user} plainly; do not claim a voice note was sent.")).toBe("Tell Alex plainly; do not claim a voice note was sent.");
		expect(named("Only {companion}'s messages get his voice.")).toBe("Only Robin's messages get his voice.");
	});

	it("the page Claude connects through", async () => {
		const html = await connect();
		expect(html).toContain("<title>Lantern House — connect</title>");
		expect(html).toContain("<h1>Connect to Lantern House</h1>\n<p>Claude is asking to come into Lantern House. The house password lets it in.</p>");
	});

	it("the last-resort error page", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await broke()).toBe("Lantern House hit an unexpected error. Reload to try again.");
	});
});

describe("in another house", () => {
	it("says that house's names, and ours nowhere", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		elsewhere();
		expect(houseName()).toBe("Linden <House>");
		const all = [named("Tell {user} that {companion} sent it."), await connect(), await broke()].join("\n");
		expect(all).toContain("Tell Sam that Kit sent it.");
		expect(all).not.toMatch(/Alex|Robin|Lantern House/);
	});

	it("a name can't write itself into the page", async () => {
		elsewhere();
		expect(await connect()).toContain("<h1>Connect to Linden &lt;House&gt;</h1>");
	});
});
