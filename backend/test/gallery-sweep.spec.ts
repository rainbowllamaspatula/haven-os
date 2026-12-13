import { describe, it, expect } from "vitest";
import { deadAfterSeconds, gaveUpMessage, SWEEP_DEAD_AFTER_S, SWEEP_MAX_ATTEMPTS, SWEEP_SLOW_AFTER_S, sweepVerdict } from "../src/gallery-sweep";

// The Gallery's sweeper makes a stuck picture again, and each time it does
// the image provider bills. Audit 4.3 (Wave 4): it had no limit, and it took
// its own slow attempts for dead and started them twice. This is the rule
// that decides what to do with one stuck row.

const NOW = Date.parse("2026-12-06T10:00:00Z");
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();

describe("what the sweeper does with one stuck picture", () => {
	it("starts a first attempt again once it has been quiet past the 30-second cut-off", () => {
		expect(sweepVerdict({ attempted_at: ago(59), sweep_attempts: 0 }, NOW)).toBe("leave");
		expect(sweepVerdict({ attempted_at: ago(60), sweep_attempts: 0 }, NOW)).toBe("redrive");
		expect(sweepVerdict({ attempted_at: ago(600), sweep_attempts: 0 }, NOW)).toBe("redrive");
	});

	it("leaves its own attempt alone for five minutes: a slow picture is not a dead one", () => {
		// The next minute's sweep used to start this one a second time.
		expect(sweepVerdict({ attempted_at: ago(61), sweep_attempts: 1 }, NOW)).toBe("leave");
		expect(sweepVerdict({ attempted_at: ago(120), sweep_attempts: 1 }, NOW)).toBe("leave");
		expect(sweepVerdict({ attempted_at: ago(299), sweep_attempts: 2 }, NOW)).toBe("leave");
		expect(sweepVerdict({ attempted_at: ago(300), sweep_attempts: 2 }, NOW)).toBe("redrive");
	});

	it("gives up after three attempts of its own", () => {
		expect(sweepVerdict({ attempted_at: ago(300), sweep_attempts: 3 }, NOW)).toBe("give_up");
		expect(sweepVerdict({ attempted_at: ago(9999), sweep_attempts: 7 }, NOW)).toBe("give_up");
		// …but not while the third is still within its time.
		expect(sweepVerdict({ attempted_at: ago(200), sweep_attempts: 3 }, NOW)).toBe("leave");
	});

	it("so one picture is made at most four times: the first, and three more", () => {
		let attempts = 0;
		let made = 1; // the request's own attempt
		for (let minute = 1; minute <= 500; minute++) {
			if (sweepVerdict({ attempted_at: ago(SWEEP_SLOW_AFTER_S), sweep_attempts: attempts }, NOW) !== "redrive") break;
			attempts++;
			made++;
		}
		expect(made).toBe(1 + SWEEP_MAX_ATTEMPTS);
	});

	it("a row from before the count existed is treated as never swept", () => {
		expect(sweepVerdict({ attempted_at: ago(120) }, NOW)).toBe("redrive");
		expect(sweepVerdict({ attempted_at: ago(120), sweep_attempts: null }, NOW)).toBe("redrive");
		expect(deadAfterSeconds(undefined)).toBe(SWEEP_DEAD_AFTER_S);
	});

	it("a date it can't read is left alone, never billed", () => {
		expect(sweepVerdict({ attempted_at: "not a date", sweep_attempts: 0 }, NOW)).toBe("leave");
	});

	it("says plainly why it stopped", () => {
		expect(gaveUpMessage(3)).toBe("it was started again 3 times and never finished — retry when ready");
	});
});
