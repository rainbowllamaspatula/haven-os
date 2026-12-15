/** The Fuse Box's Rooms page: which rooms this house has, and adding or taking one out (../../house-rooms.ts). */
import type { Circuit } from "../../room-code";
import { NeedsPaste, addRoom, removeRoom, roomsIn } from "../../house-rooms";
import { HOUSE_ROOMS } from "../../../../shared/house-rooms";

export const handleRoomsCircuit: Circuit = async (request, url, _env, db, cors) => {
	const list = async () => {
		const here = await roomsIn(db);
		return Response.json({ ok: true, here: HOUSE_ROOMS.map((r) => r.id).filter((id) => here.has(id)) }, { headers: cors });
	};
	const change = url.pathname.match(/^\/api\/fusebox\/rooms\/([a-z_]+)\/(add|remove)$/);
	if (url.pathname !== "/api/fusebox/rooms" && !change) return null;
	try {
		if (request.method === "GET" && !change) return await list();
		if (request.method === "POST" && change) {
			const [, id, what] = change;
			if (!HOUSE_ROOMS.some((r) => r.id === id)) return Response.json({ ok: false, error: "There's no room called that." }, { status: 404, headers: cors });
			await (what === "add" ? addRoom : removeRoom)(db, id);
			return await list();
		}
	} catch (err) {
		return Response.json({ ok: false, error: err instanceof Error ? err.message : String(err), ...(err instanceof NeedsPaste ? { needs: "paste" } : {}) }, { status: 502, headers: cors });
	}
	return null;
};
