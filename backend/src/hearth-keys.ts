/**
 * The Hearth's keys (Home Assistant).
 */
import type { KeyVerdict, RoomKey } from "./room-code";
import { haServer, mcpAddress, pingMcp } from "./mcp";

const pingHome = async (env: Env): Promise<KeyVerdict> => pingMcp(await haServer(env));

export const HEARTH_KEYS: RoomKey[] = [
	{
		// One test covers the pair: a real MCP initialize against the endpoint
		// with the token — the only honest way to test either.
		name: "HA_MCP_URL",
		place: 13,
		consumer: "the Hearth · home tools (MCP endpoint)",
		test: pingHome,
		// Home Assistant's own address, pasted, gets the /api/mcp it needs.
		tidy: mcpAddress,
	},
	{
		name: "HA_TOKEN",
		place: 14,
		consumer: "the Hearth · home tools",
		test: pingHome,
	},
];
