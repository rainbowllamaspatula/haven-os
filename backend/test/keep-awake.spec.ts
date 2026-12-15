import { describe, expect, it, vi } from "vitest";
import { pretendDb } from "./pretend-db";
import { keepAwake, onTheHour } from "../src/keep-awake";
import { jobsOf } from "../src/room-code";
import { HOUSE } from "../src/rooms";

describe("keeping a quiet database awake", () => {
	it("runs on the hour, and no other minute", () => {
		expect(onTheHour(Date.UTC(2026, 11, 14, 10, 0))).toBe(true);
		expect(onTheHour(Date.UTC(2026, 11, 14, 10, 7))).toBe(false);
		expect(onTheHour(Date.UTC(2026, 11, 14, 10, 59, 59))).toBe(false);
	});

	it("is one of the house's jobs", () => {
		expect(jobsOf(HOUSE).some((job) => job.run === keepAwake && job.due === onTheHour)).toBe(true);
	});

	it("writes when it last did, over the note it left before", async () => {
		const house = pretendDb({ preferences: [{ key: "house.awake", value: { at: "2026-12-01T00:00:00.000Z" } }] });
		await keepAwake({} as Env, house.db());
		const at = (house.setting("house.awake") as { at: string }).at;
		expect(Date.now() - Date.parse(at)).toBeLessThan(5_000);
		expect(house.tables.preferences).toHaveLength(1);
	});

	it("says so, and carries on, when the write fails", async () => {
		const said = vi.spyOn(console, "error").mockImplementation(() => {});
		const db = { from: () => ({ upsert: async () => ({ error: { message: "asleep" } }) }) };
		await expect(keepAwake({} as Env, db as never)).resolves.toBeUndefined();
		expect(said).toHaveBeenCalledWith("keeping the database awake:", "asleep");
		said.mockRestore();
	});
});
