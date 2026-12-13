/**
 * The Gallery's key.
 */
import type { RoomKey } from "./room-code";
import { probe } from "./key-probe";
import { getSecret } from "./secrets";

export const GALLERY_KEYS: RoomKey[] = [
	{
		// Models list: free, and on the same v2 API the Gallery generates
		// against (v1 paths 401 even for a good key — caught live, 18 Jul).
		// NEVER a generation.
		name: "GETIMG_API_KEY",
		place: 11,
		consumer: "the Gallery",
		test: probe("getimg", "https://api.getimg.ai/v2/models", async (env) => ({ Authorization: `Bearer ${await getSecret(env, "GETIMG_API_KEY")}` })),
	},
];
