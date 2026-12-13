/**
 * The Fuse Box's panel routes (/api/fusebox/*), one file per circuit.
 *
 * Nothing here checks the lock. index.ts does, before it calls this: the house
 * gate, then the side gate (login and status are answered there too). By the
 * time a request gets here the panel is open.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { HOUSE } from "../../rooms";
import { circuitsOf, type Circuit } from "../../room-code";
import type { Cors, HouseRequest } from "../door";
import { handleKeysCircuit } from "./keys";
import { handleIdentityCircuit } from "./identity";
import { handleMemoriesCircuit } from "./memories";
import { handleReferencesCircuit } from "./references";
import { handleWorkshopCircuit } from "./workshop";
import { handleDecorCircuit } from "./decor";

/** Every room's own circuits (rooms.ts), then the house's. No two answer the same address. */
const CIRCUITS: Circuit[] = [
	...circuitsOf(HOUSE),
	handleKeysCircuit,
	handleIdentityCircuit,
	handleMemoriesCircuit,
	handleReferencesCircuit,
	handleWorkshopCircuit,
	handleDecorCircuit,
];

export async function handleFuseBox(request: HouseRequest, url: URL, env: Env, fuseboxDb: SupabaseClient, CORS: Cors): Promise<Response> {
	for (const circuit of CIRCUITS) {
		const answer = await circuit(request, url, env, fuseboxDb, CORS);
		if (answer) return answer;
	}

	// Later circuits land here, already behind the lock.
	return Response.json({ ok: false, error: "No such fuse." }, { status: 404, headers: CORS });
}
