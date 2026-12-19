import { describe, expect, it } from "vitest";
import { loginPage } from "../src/auth";
import { frontDoor } from "../src/front-door";

describe("the front door", () => {
	it("wears Lantern, says it's the owner's, and is otherwise the same page", async () => {
		const was = await loginPage().text();
		const now = frontDoor(was);
		// Every colour on the page is one this knows about, but the soft red for a wrong password.
		const colours = new Set(was.match(/#[0-9a-f]{6}\b/gi));
		colours.delete("#d98a8a");
		for (const colour of colours) expect(now, colour).not.toContain(colour);
		expect(now).toContain("#EDA94E");
		expect(now).not.toContain("This is ours");
		// How it logs somebody in isn't touched.
		const script = (html: string) => html.slice(html.indexOf("<script>"));
		expect(script(now)).toBe(script(was));
	});
});
