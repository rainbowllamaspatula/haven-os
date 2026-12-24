/** The Fuse Box's Connected apps page: the door an AI app comes in by, and what it shares (../../connect-door.ts). */
import type { Circuit } from "../../room-code";
import { SHAREABLE, disconnectAll, loadDoor, saveDoor, type DoorSettings } from "../../connect-door";
import { roomsIn } from "../../house-rooms";

export const handleConnectCircuit: Circuit = async (request, url, _env, db, cors) => {
	const path = url.pathname;
	if (!["/api/fusebox/connect", "/api/fusebox/connect/save", "/api/fusebox/connect/disconnect"].includes(path)) return null;

	/** How it's set, without the door's turn: that's what tells a good pass from an old one. */
	const say = async ({ on, change, rooms }: DoorSettings) => {
		const here = await roomsIn(db);
		return Response.json(
			{
				ok: true,
				address: `${url.origin}/mcp`,
				on,
				change,
				rooms: SHAREABLE.filter((s) => here.has(s.row)).map(({ id, name, icon, what, changes }) => ({ id, name, icon, what, changes, shared: rooms.includes(id) })),
			},
			{ headers: cors },
		);
	};
	const no = (error: string, status: number) => Response.json({ ok: false, error }, { status, headers: cors });

	try {
		if (path === "/api/fusebox/connect") return request.method === "GET" ? await say(await loadDoor(db)) : null;
		if (request.method !== "POST") return null;
		if (path.endsWith("/disconnect")) return await say(await disconnectAll(db));

		const body = (await request.json().catch(() => null)) as { on?: unknown; change?: unknown; rooms?: unknown } | null;
		const { on, change, rooms } = body ?? {};
		if (typeof on !== "boolean" || typeof change !== "boolean" || !Array.isArray(rooms) || !rooms.every((r) => typeof r === "string")) return no("That isn't how the door is set.", 400);
		const unknown = rooms.find((r) => !SHAREABLE.some((s) => s.id === r));
		if (unknown !== undefined) return no("There's no room called that to share.", 400);
		return await say(await saveDoor(db, { on, change, rooms }));
	} catch (err) {
		return no(err instanceof Error ? err.message : String(err), 502);
	}
};
