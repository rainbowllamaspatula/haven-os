/** Every address the Worker answers. proof.spec.ts fails if the source names one that isn't here. */
import { UUID } from "./house";

const under = (prefix: string, paths: string[]) => paths.map((p) => (p ? `${prefix}/${p}` : prefix));

export const PATHS = [
	"/api/setup/status", "/api/setup/test-key", "/api/setup/complete", "/api/setup/owner", "/api/login", "/mcp",
	"/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server",
	"/oauth/register", "/oauth/authorize", "/oauth/token",
	"/", "/sw.js", "/manifest.webmanifest", "/assets/missing.js",
	...under("/api/fusebox", [
		"login", "status", "keys", "keys/NOTION_TOKEN", "keys/NOTION_TOKEN/save", "keys/NOTION_TOKEN/test", "prompt", `prompt/${UUID}`, `prompt/${UUID}/restore`,
		"voice", "voice/save", "voice/validate", "identity", "identity/save", "landing", "landing/save", "brain-model", "brain-model/save",
		"memories", `memories/${UUID}`, `memories/${UUID}/save`, `memories/${UUID}/delete`, "memories/import", "memories/embed-missing",
		"references", `references/${UUID}`, `references/${UUID}/save`, `references/${UUID}/delete`, "gallery/models", "gallery/models/save", "gallery/models/delete",
		"hearth", "hearth/save", "hearth/available", "hearth/vacuums", "hearth/vacuums/save", "hearth/audio", "hearth/audio/save", "hearth/validate-area", "hearth/house", "hearth/house/save", "hearth/scenes", "hearth/scenes/save",
		"workshop", "workshop/save", "workshop/databases", "workshop/blocks", "workshop/blocks/save", "workshop/schema", `workshop/schema?id=${UUID}`,
		"decor", "decor/import-parse", "decor/deactivate", `decor/${UUID}`, `decor/${UUID}/activate`,
		"notion", "notion/save", "notion/databases", `notion/columns?id=${UUID}`, "updates", "updates/start", "rooms", "rooms/gallery/add", "rooms/gallery/remove", "rooms/cellar/add",
		"kitchen", "kitchen/save",
	]),
	"/api/decor/active", "/api/message", "/api/history", "/api/chat/photos", `/api/chat/photo/chat/${UUID}.jpg`, `/api/voice/${UUID}`, "/api/voice/say",
	"/api/birthdays", ...under("/api/birthdays", ["create", "update", "delete"]),
	...under("/api/kitchen", ["state", "recipe", "suggest", "list", "log", "log/undo", "plan", "stock", "pepsi", "product", "list/add", "list/tick"]),
	...under("/api/gallery", ["generate", "oneoff", "images", "references", `file/images/${UUID}.png`, "favourite", "update", "retry", "delete"]),
	"/api/sync-health", "/api/identity", "/api/readiness", "/api/rooms", "/api/house/update", "/api/mood", "/api/calendar", "/api/ambient", "/api/calendar/agenda",
	"/api/projects", "/api/workshop/blocks", "/api/workshop/block", "/api/workshop/block?name=Reading", "/api/notion", "/api/notion?q=shed", "/api/weather", "/api/weather?lat=51.5&lon=-0.1",
	...under("/api/home", ["", "light", "plug", "history", "action", "scene", "scenes", "vacuum", "media", "all-off", "goodnight"]),
	"/api/nothing-here",
];
