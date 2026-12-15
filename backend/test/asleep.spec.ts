import { describe, expect, it } from "vitest";
import { databaseAway, wakeLink } from "../src/asleep";

describe("a database that can't be reached", () => {
	it("links to the project's own page when the address says which", () => {
		expect(wakeLink("https://abcdefghijklmnopqrst.supabase.co")).toBe("https://supabase.com/dashboard/project/abcdefghijklmnopqrst");
		expect(wakeLink("https://example.test")).toBe("https://supabase.com/dashboard/projects");
		expect(wakeLink(undefined)).toBe("https://supabase.com/dashboard/projects");
	});

	it("tells the app it's asleep, where to wake it, and what went wrong", async () => {
		const res = databaseAway("https://abcdefghijklmnopqrst.supabase.co", new Error("fetch failed"), true, { "X-Cors": "yes" });
		expect(res.status).toBe(503);
		expect(res.headers.get("X-Cors")).toBe("yes");
		expect(res.headers.get("Cache-Control")).toBe("no-store");
		expect(await res.json()).toMatchObject({ ok: false, asleep: true, wake: "https://supabase.com/dashboard/project/abcdefghijklmnopqrst", why: "fetch failed" });
	});

	it("gives a browser a page with the way to wake it, and the error escaped", async () => {
		const res = databaseAway("https://abcdefghijklmnopqrst.supabase.co", new Error("<b>no</b>"), false, {});
		expect(res.status).toBe(503);
		expect(res.headers.get("Content-Type")).toContain("text/html");
		const page = await res.text();
		expect(page).toContain("Restore project");
		expect(page).toContain('href="https://supabase.com/dashboard/project/abcdefghijklmnopqrst"');
		expect(page).toContain("&#60;b&#62;no&#60;/b&#62;");
		expect(page).not.toContain("<b>no</b>");
	});
});
