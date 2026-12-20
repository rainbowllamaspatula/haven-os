/**
 * The Fuse Box's Identity circuit: the prompt and its versions, the voice, the names,
 * where the house opens, and which Claude he thinks with.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchWithTimeout } from "../../http";
import { loadVoiceIdentity } from "../../voice";
import { hiddenRows, rowHidden } from "../../rooms";
import { getSecret } from "../../secrets";
import { settleHere } from "../../house-place";
import { loadIdentityProfile, validateIdentityProfile } from "../../identity";
import { BRAIN_MODEL_KEY, DEFAULT_BRAIN_MODEL, isModelId, listAnthropicModels } from "../../brain-model";
import { BRAIN_PROVIDER_KEY } from "../../brain/choice";
import { OTHER_BRAINS } from "../../this-house";
import { DEFAULT_LANDING, FALLBACK_LANDING, LANDING_KEY } from "../../landing";
import type { Cors, HouseRequest } from "../door";
import { prefs } from "./prefs";

export async function handleIdentityCircuit(
	request: HouseRequest,
	url: URL,
	env: Env,
	fuseboxDb: SupabaseClient,
	CORS: Cors,
): Promise<Response | null> {
	const { readPref, writePref } = prefs(fuseboxDb);

	// ── The Identity circuit (Phase 3) — the versioned static prompt and
	// the voice identity. Append-only versions; restore is a pointer flip
	// (the Snuffles test); voice is a preferences row. ────────────────────
	if (request.method === "GET" && url.pathname === "/api/fusebox/prompt") {
		const { data, error } = await fuseboxDb
			.from("prompt_versions")
			.select("id, content, note, created_at, is_active")
			.order("created_at", { ascending: false });
		if (error) {
			return Response.json({ ok: false, error: error.message }, { status: 500, headers: CORS });
		}
		const active = (data ?? []).find((v) => v.is_active) ?? null;
		return Response.json(
			{
				ok: true,
				active: active
					? { id: active.id, content: active.content, note: active.note, created_at: active.created_at }
					: null,
				versions: (data ?? []).map((v) => ({
					id: v.id,
					note: v.note,
					created_at: v.created_at,
					chars: v.content.length,
					is_active: v.is_active,
				})),
			},
			{ headers: CORS },
		);
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/prompt") {
		let body: { content?: unknown; note?: unknown };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const content = typeof body.content === "string" ? body.content : "";
		if (!content.trim()) {
			return Response.json({ ok: false, error: "The prompt must not be empty." }, { status: 400, headers: CORS });
		}
		const { data, error } = await fuseboxDb.rpc("save_prompt_version", {
			p_content: content,
			p_note: typeof body.note === "string" && body.note.trim() ? body.note.trim() : null,
		});
		if (error) {
			return Response.json({ ok: false, error: error.message }, { status: 500, headers: CORS });
		}
		return Response.json({ ok: true, id: data }, { headers: CORS });
	}

	const promptPreview = url.pathname.match(/^\/api\/fusebox\/prompt\/([0-9a-f-]{36})$/);
	if (request.method === "GET" && promptPreview) {
		const { data, error } = await fuseboxDb
			.from("prompt_versions")
			.select("id, content, note, created_at, is_active")
			.eq("id", promptPreview[1])
			.maybeSingle();
		if (error || !data) {
			return Response.json({ ok: false, error: error?.message ?? "No such version." }, { status: 404, headers: CORS });
		}
		return Response.json({ ok: true, version: data }, { headers: CORS });
	}

	const promptRestore = url.pathname.match(/^\/api\/fusebox\/prompt\/([0-9a-f-]{36})\/restore$/);
	if (request.method === "POST" && promptRestore) {
		const { error } = await fuseboxDb.rpc("activate_prompt_version", { p_id: promptRestore[1] });
		if (error) {
			return Response.json({ ok: false, error: error.message }, { status: 500, headers: CORS });
		}
		return Response.json({ ok: true }, { headers: CORS });
	}

	if (request.method === "GET" && url.pathname === "/api/fusebox/voice") {
		const { data, error } = await fuseboxDb
			.from("preferences")
			.select("value")
			.eq("key", "identity.voice")
			.maybeSingle();
		if (error) {
			return Response.json({ ok: false, error: error.message }, { status: 500, headers: CORS });
		}
		const v = (data?.value ?? {}) as { voice_id?: string; model_id?: string };
		return Response.json(
			{ ok: true, voice_id: v.voice_id ?? "", model_id: v.model_id ?? "" },
			{ headers: CORS },
		);
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/voice/save") {
		let body: { voice_id?: unknown; model_id?: unknown };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const voiceId = typeof body.voice_id === "string" ? body.voice_id.trim() : "";
		const modelId = typeof body.model_id === "string" ? body.model_id.trim() : "";
		if (!voiceId || !modelId) {
			return Response.json(
				{ ok: false, error: "Both voice_id and model_id are required." },
				{ status: 400, headers: CORS },
			);
		}
		const { error } = await fuseboxDb.from("preferences").upsert(
			{
				key: "identity.voice",
				value: { voice_id: voiceId, model_id: modelId },
				updated_at: new Date().toISOString(),
			},
			{ onConflict: "key" },
		);
		if (error) {
			return Response.json({ ok: false, error: error.message }, { status: 500, headers: CORS });
		}
		return Response.json({ ok: true }, { headers: CORS });
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/voice/validate") {
		// Confirms the SAVED voice_id exists on the ElevenLabs account —
		// a voices-list lookup, free, never a render.
		try {
			const [elevenKey, identity] = await Promise.all([
				getSecret(env, "ELEVENLABS_API_KEY"),
				loadVoiceIdentity(env),
			]);
			const res = await fetchWithTimeout(
				"https://api.elevenlabs.io/v1/voices",
				{ headers: { "xi-api-key": elevenKey } },
				{ service: "elevenlabs" },
			);
			if (!res.ok) {
				return Response.json(
					{ ok: true, valid: false, detail: `ElevenLabs answered ${res.status} — the key looks wrong or revoked.` },
					{ headers: CORS },
				);
			}
			const listed = (await res.json()) as { voices?: Array<{ voice_id: string; name?: string }> };
			const match = (listed.voices ?? []).find((v) => v.voice_id === identity.voiceId);
			return Response.json(
				{
					ok: true,
					valid: !!match,
					detail: match
						? `Voice found: ${match.name ?? identity.voiceId} (model ${identity.modelId}).`
						: `No voice with id ${identity.voiceId} on this ElevenLabs account.`,
				},
				{ headers: CORS },
			);
		} catch (e) {
			return Response.json(
				{ ok: true, valid: false, detail: e instanceof Error ? e.message : String(e) },
				{ headers: CORS },
			);
		}
	}

	// ── The Identity circuit's profile half (Haven fork): the names every
	// surface resolves through. Same preferences-row pattern as voice. ───
	if (request.method === "GET" && url.pathname === "/api/fusebox/identity") {
		try {
			const profile = await loadIdentityProfile(env, fuseboxDb);
			return Response.json({ ok: true, identity: profile }, { headers: CORS });
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message },
				{ status: 500, headers: CORS },
			);
		}
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/identity/save") {
		let body: unknown;
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const valid = validateIdentityProfile(body);
		if (!valid.ok) {
			return Response.json({ ok: false, error: valid.error }, { status: 400, headers: CORS });
		}
		const { error } = await fuseboxDb.from("preferences").upsert(
			{
				key: "identity.profile",
				value: valid.profile,
				updated_at: new Date().toISOString(),
			},
			{ onConflict: "key" },
		);
		if (error) {
			return Response.json({ ok: false, error: error.message }, { status: 500, headers: CORS });
		}
		settleHere(valid.profile);
		return Response.json({ ok: true, identity: valid.profile }, { headers: CORS });
	}

	// Where the house opens (17 Oct 2026): the landing_room preference,
	// set from the Identity circuit. Any live room; the app falls back
	// to the Front Room if this ever can't be read.
	if (request.method === "GET" && url.pathname === "/api/fusebox/landing") {
		try {
			const [value, roomsRes] = await Promise.all([
				readPref(LANDING_KEY),
				fuseboxDb.from("rooms").select("name, display_name, status").order("sort_order"),
			]);
			if (roomsRes.error) throw new Error(roomsRes.error.message);
			// A room behind a flag can't be picked while its door is shut.
			const hidden = await hiddenRows(fuseboxDb);
			const rooms = ((roomsRes.data ?? []) as { name: string; display_name: string; status: string }[])
				.filter((r) => r.status === "live" && !hidden.has(r.name))
				.map((r) => ({ name: r.name, display_name: r.display_name }));
			// Nobody's chosen: where it opens then, as landing.ts has it.
			const unset = rooms.some((r) => r.name === DEFAULT_LANDING) ? DEFAULT_LANDING : FALLBACK_LANDING;
			return Response.json(
				{ ok: true, landing_room: typeof value === "string" ? value : unset, rooms },
				{ headers: CORS },
			);
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/landing/save") {
		let body: { landing_room?: unknown };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const want = typeof body.landing_room === "string" ? body.landing_room : "";
		try {
			const { data, error } = await fuseboxDb.from("rooms").select("status").eq("name", want).maybeSingle();
			if (error) throw new Error(error.message);
			if (data?.status !== "live" || (await rowHidden(fuseboxDb, want))) {
				return Response.json(
					{ ok: false, error: "The landing room has to be a live room." },
					{ status: 400, headers: CORS },
				);
			}
			await writePref(LANDING_KEY, want);
			return Response.json({ ok: true }, { headers: CORS });
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	// Which Claude Jay thinks with (24 Oct 2026): the brain.model
	// preference, picked from the models the Anthropic key can reach.
	if (request.method === "GET" && url.pathname === "/api/fusebox/brain-model") {
		try {
			const [value, models] = await Promise.all([
				readPref(BRAIN_MODEL_KEY),
				getSecret(env, "ANTHROPIC_API_KEY").then(listAnthropicModels),
			]);
			return Response.json(
				{
					ok: true,
					model: isModelId(value) ? value : DEFAULT_BRAIN_MODEL,
					default: DEFAULT_BRAIN_MODEL,
					models,
				},
				{ headers: CORS },
			);
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/brain-model/save") {
		let body: { model?: unknown };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const want = isModelId(body.model) ? body.model : "";
		try {
			const models = await listAnthropicModels(await getSecret(env, "ANTHROPIC_API_KEY"));
			if (!models.some((m) => m.id === want)) {
				return Response.json(
					{ ok: false, error: "That model isn't on the Anthropic key's list." },
					{ status: 400, headers: CORS },
				);
			}
			// In a house that can choose, picking a Claude here means thinking with Anthropic.
			if (OTHER_BRAINS) await writePref(BRAIN_PROVIDER_KEY, { service: "anthropic" });
			await writePref(BRAIN_MODEL_KEY, want);
			return Response.json({ ok: true }, { headers: CORS });
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	return null;
}
