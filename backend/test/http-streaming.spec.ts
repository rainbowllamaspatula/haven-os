import { afterEach, describe, it, expect, vi } from "vitest";
import { fetchStreaming } from "../src/http";

// fetchStreaming (audit 3.5 / 4.2, 10 Nov 2026): the timeout is the longest
// SILENCE allowed, never the length of the whole stream. The brain's reply
// used a single wall-clock timer, which is a hidden second cap on how much
// Robin can write in one go.

const enc = new TextEncoder();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A response whose body sends each chunk after its own delay (ms), then ends — or hangs. */
function trickle(chunks: Array<[delay: number, text: string]>, thenHang = false): Response {
	let i = 0;
	return new Response(
		new ReadableStream<Uint8Array>({
			async pull(controller) {
				if (i >= chunks.length) {
					if (thenHang) await new Promise(() => {});
					controller.close();
					return;
				}
				const [delay, text] = chunks[i++];
				await wait(delay);
				controller.enqueue(enc.encode(text));
			},
		}),
	);
}

afterEach(() => vi.unstubAllGlobals());

describe("fetchStreaming", () => {
	it("lets a stream run far longer than the timeout, as long as it keeps talking", async () => {
		// Six chunks 40ms apart = 240ms in all, against a 100ms silence limit.
		vi.stubGlobal("fetch", vi.fn(async () => trickle(Array.from({ length: 6 }, (_, n) => [40, `part${n} `] as [number, string]))));
		const res = await fetchStreaming("https://example.test/stream", {}, { timeoutMs: 100 });
		expect(await res.text()).toBe("part0 part1 part2 part3 part4 part5 ");
	});

	it("fails plainly when the stream goes quiet, after delivering what had arrived", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => trickle([[10, "first "]], true)));
		const res = await fetchStreaming("https://example.test/stream", {}, { timeoutMs: 60, service: "anthropic" });
		const reader = res.body!.getReader();
		const first = await reader.read();
		expect(new TextDecoder().decode(first.value)).toBe("first ");
		await expect(reader.read()).rejects.toMatchObject({ name: "TimeoutError" });
	});

	it("fails plainly when the response never starts", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(
				(_url: string, init?: RequestInit) =>
					new Promise<Response>((_, reject) => {
						init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
					}),
			),
		);
		await expect(fetchStreaming("https://example.test/stream", {}, { timeoutMs: 50 })).rejects.toMatchObject({
			name: "TimeoutError",
		});
	});

	it("passes status and headers through, and an error body still reads", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => new Response("overloaded", { status: 529, headers: { "x-test": "1" } })));
		const res = await fetchStreaming("https://example.test/stream", {}, { timeoutMs: 100 });
		expect(res.status).toBe(529);
		expect(res.headers.get("x-test")).toBe("1");
		expect(await res.text()).toBe("overloaded");
	});
});
