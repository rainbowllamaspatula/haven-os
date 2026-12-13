/**
 * The Fuse Box's Décor circuit: themes, versions, and which one the house wears (decor.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
	COLOR_SLOTS,
	FONT_SLOTS,
	FONT_KEYS,
	FONT_STACKS,
	validateDecorTokens,
	sanitizeDecorTokens,
	decorCss,
	parseDecorImport,
} from "../../decor";
import { loadIdentityProfile, resolveIdentityText } from "../../identity";
import type { Cors, HouseRequest } from "../door";

export async function handleDecorCircuit(
	request: HouseRequest,
	url: URL,
	env: Env,
	fuseboxDb: SupabaseClient,
	CORS: Cors,
): Promise<Response | null> {
	// ── The Décor circuit (19 Jul brief) — themes as data, versioned ──
	// Append-only exactly like Identity: every save is a new version,
	// restore/activate is a pointer flip, at most one active across all
	// themes, zero active = the compiled-in neutral default.
	if (request.method === "GET" && url.pathname === "/api/fusebox/decor") {
		const { data, error } = await fuseboxDb
			.from("decor_theme_versions")
			.select("id, name, note, is_active, created_at")
			.order("created_at", { ascending: false });
		if (error) {
			return Response.json({ ok: false, error: error.message }, { status: 500, headers: CORS });
		}
		// Slot labels resolve {companion} from Identity — "Jay's bubble" on
		// ours; the keys never change.
		const labelProfile = await loadIdentityProfile(env, fuseboxDb).catch(() => null);
		const withLabels = <T extends { label: string }>(slots: readonly T[]): T[] =>
			labelProfile
				? slots.map((s) => ({ ...s, label: resolveIdentityText(s.label, labelProfile) }))
				: [...slots];
		return Response.json(
			{
				ok: true,
				versions: data ?? [],
				registry: {
					colors: withLabels(COLOR_SLOTS),
					fonts: withLabels(FONT_SLOTS),
					font_options: FONT_KEYS.map((key) => ({ key, stack: FONT_STACKS[key] })),
				},
			},
			{ headers: CORS },
		);
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/decor") {
		let body: { name?: unknown; tokens?: unknown; note?: unknown };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const name = typeof body.name === "string" ? body.name.trim() : "";
		if (!name || name.length > 40) {
			return Response.json(
				{ ok: false, error: "Theme name must be 1-40 chars." },
				{ status: 400, headers: CORS },
			);
		}
		const valid = validateDecorTokens(body.tokens);
		if (!valid.ok) {
			return Response.json({ ok: false, error: valid.error }, { status: 400, headers: CORS });
		}
		const note = typeof body.note === "string" && body.note.trim() ? body.note.trim() : null;
		const { data, error } = await fuseboxDb.rpc("save_decor_version", {
			p_name: name,
			p_tokens: valid.tokens,
			p_note: note,
		});
		if (error) {
			return Response.json({ ok: false, error: error.message }, { status: 500, headers: CORS });
		}
		return Response.json({ ok: true, id: data }, { headers: CORS });
	}

	// Import step 1 of 2: parse a pasted :root-style token file into an
	// honest mapping report (mapped / unmapped / unfilled). Nothing is
	// saved here — the client shows the report, Elle confirms, and the
	// confirmed tokens come back through the normal save route above.
	if (request.method === "POST" && url.pathname === "/api/fusebox/decor/import-parse") {
		let body: { text?: unknown };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const text = typeof body.text === "string" ? body.text : "";
		if (!text.trim()) {
			return Response.json({ ok: false, error: "Paste a token file first." }, { status: 400, headers: CORS });
		}
		if (text.length > 100_000) {
			return Response.json(
				{ ok: false, error: "That paste is over 100 KB — not a token file." },
				{ status: 400, headers: CORS },
			);
		}
		return Response.json({ ok: true, report: parseDecorImport(text) }, { headers: CORS });
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/decor/deactivate") {
		const { error } = await fuseboxDb.rpc("deactivate_decor");
		if (error) {
			return Response.json({ ok: false, error: error.message }, { status: 500, headers: CORS });
		}
		return Response.json({ ok: true }, { headers: CORS });
	}

	const decorVersion = url.pathname.match(/^\/api\/fusebox\/decor\/([0-9a-f-]{36})$/);
	if (request.method === "GET" && decorVersion) {
		const { data, error } = await fuseboxDb
			.from("decor_theme_versions")
			.select("id, name, note, is_active, created_at, tokens")
			.eq("id", decorVersion[1])
			.maybeSingle();
		if (error || !data) {
			return Response.json(
				{ ok: false, error: error?.message ?? "No such version." },
				{ status: error ? 500 : 404, headers: CORS },
			);
		}
		const tokens = sanitizeDecorTokens(data.tokens);
		return Response.json(
			{
				ok: true,
				version: {
					id: data.id,
					name: data.name,
					note: data.note,
					is_active: data.is_active,
					created_at: data.created_at,
					tokens,
					// Ready-to-wear CSS for the panel's in-session preview.
					css: decorCss(tokens),
				},
			},
			{ headers: CORS },
		);
	}

	const decorActivate = url.pathname.match(/^\/api\/fusebox\/decor\/([0-9a-f-]{36})\/activate$/);
	if (request.method === "POST" && decorActivate) {
		const { error } = await fuseboxDb.rpc("activate_decor_version", { p_id: decorActivate[1] });
		if (error) {
			return Response.json({ ok: false, error: error.message }, { status: 500, headers: CORS });
		}
		return Response.json({ ok: true }, { headers: CORS });
	}

	return null;
}
