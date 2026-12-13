/** Every address the Worker answers. proof.spec.ts fails if the source names one that isn't here. */
import { UUID } from "./house";

const under = (prefix: string, paths: string[]) => paths.map((p) => (p ? `${prefix}/${p}` : prefix));

export const PATHS = [
	"/api/setup/status", "/api/setup/test-key", "/api/setup/complete", "/api/login", "/mcp",
	"/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server",
	"/oauth/register", "/oauth/authorize", "/oauth/token",
	"/", "/sw.js", "/manifest.webmanifest", "/assets/missing.js",
	...under("/api/fusebox", [
		"login", "status", "keys", "keys/NOTION_TOKEN", "keys/NOTION_TOKEN/test", "prompt", `prompt/${UUID}`, `prompt/${UUID}/restore`,
		"voice", "voice/validate", "identity", "memories", `memories/${UUID}`, "memories/import", "references", `references/${UUID}`,
		"hearth", "hearth/available", "hearth/vacuums", "hearth/audio", "hearth/validate-area",
		"workshop", "workshop/databases", "workshop/blocks", "workshop/schema", `workshop/schema?id=${UUID}`,
		"decor", "decor/import-parse", "decor/deactivate", `decor/${UUID}`, `decor/${UUID}/activate`,
	]),
	"/api/decor/active", "/api/message", "/api/history", "/api/chat/photos", `/api/chat/photo/chat/${UUID}.jpg`, `/api/voice/${UUID}`, "/api/voice/say",
	...under("/api/gallery", ["generate", "images", "references", `file/images/${UUID}.png`, "favourite", "retry", "delete"]),
	"/api/sync-health", "/api/identity", "/api/readiness", "/api/rooms", "/api/mood", "/api/calendar", "/api/ambient", "/api/calendar/agenda",
	"/api/projects", "/api/workshop/blocks", "/api/workshop/block", "/api/workshop/block?name=Reading", "/api/notion", "/api/notion?q=shed", "/api/weather", "/api/weather?lat=51.5&lon=-0.1",
	...under("/api/home", ["", "light", "scene", "vacuum", "media", "all-off", "goodnight"]),
	"/api/nothing-here",
];
