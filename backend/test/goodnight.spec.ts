import { describe, it, expect } from "vitest";
import { HomeActionError, lightIdsByName, runGoodnight } from "../src/home";

// Goodnight's order (audit 3.9, 10 Nov 2026). It used to turn every light off
// and THEN bring the path-to-bed light back on; when that second step failed
// the house was dark and the panel said "Goodnight didn't take — house
// unchanged". Now the path light goes on first, and a failure says whether
// the house had already been touched.

const fails = (why: string) => async () => {
	throw new Error(why);
};

describe("runGoodnight", () => {
	it("puts the path light on before anything goes off", async () => {
		const order: string[] = [];
		await runGoodnight({
			pathLight: async () => {
				order.push("path light on");
			},
			restOff: async () => {
				order.push("the rest off");
			},
		});
		expect(order).toEqual(["path light on", "the rest off"]);
	});

	it("turns nothing off when the path light won't come on, and says the house wasn't touched", async () => {
		let restRan = false;
		const run = runGoodnight({
			pathLight: fails("Home Assistant refused light.turn_on (500)."),
			restOff: async () => {
				restRan = true;
			},
		});
		await expect(run).rejects.toBeInstanceOf(HomeActionError);
		await expect(run).rejects.toMatchObject({ partial: false });
		await expect(run).rejects.toThrow("the path light didn't come on");
		expect(restRan).toBe(false); // never dark: nothing was switched off
	});

	it("says the path light is on when the rest fails — never 'unchanged'", async () => {
		let pathOn = false;
		const run = runGoodnight({
			pathLight: async () => {
				pathOn = true;
			},
			restOff: fails("Home Assistant refused light.turn_off (502)."),
		});
		await expect(run).rejects.toMatchObject({ partial: true });
		await expect(run).rejects.toThrow("The path light is on, but the rest didn't switch off");
		expect(pathOn).toBe(true);
	});
});

describe("lightIdsByName", () => {
	const lights = [
		{ id: "light.lamp2", name: "Bedroom", nickname: null },
		{ id: "light.lamp1", name: "Lamp", nickname: "Reading light" },
	];

	it("finds the path light by its HA name or its nickname, whatever the case", () => {
		expect(lightIdsByName(lights, "bedroom")).toEqual(["light.lamp2"]);
		expect(lightIdsByName(lights, " Reading Light ")).toEqual(["light.lamp1"]);
	});

	it("finds nothing for a light the room doesn't show", () => {
		expect(lightIdsByName(lights, "Hallway")).toEqual([]);
	});
});
