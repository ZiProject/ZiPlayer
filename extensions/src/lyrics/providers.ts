import axios from "axios";
import { isSupportedLyricsDBUrl } from "./metadata";
import { formatLinesToLRC, normalizeSyncType, parseEnhancedLRC, parseTTML, stripLRCTags } from "./parser";
import { pickBestLRCLIB, pickScoredCandidate, scoreResult } from "./scoring";
import type { LyricsFetchContext, LyricsLineEntry, LyricsProvider, LyricsResult, LyricsSyncType } from "./types";

const USER_AGENT = "ZiPlayer/1.1.0 (+https://github.com/ZiProject/ZiPlayer; contact: zijipia@gmail.com)";

export async function httpGet<T = any>(url: string, extraHeaders?: Record<string, string>): Promise<T | null> {
	return axios
		.get<T>(url, {
			timeout: 5_000,
			headers: {
				"User-Agent": USER_AGENT,
				...(extraHeaders || {}),
			},
		})
		.then((r) => r.data)
		.catch(() => null);
}

export async function fetchFromProvider(
	provider: LyricsProvider,
	ctx: LyricsFetchContext,
	debug?: (msg: string) => void,
): Promise<LyricsResult | null> {
	switch (provider) {
		case "lastwave":
			return queryLastWave(ctx);
		case "lrcred":
			return queryLrcRed(ctx);
		case "amll":
			return queryAMLL(ctx);
		case "lyricsdb":
			return queryLyricsDB(ctx);
		case "lrclib": {
			let lr = await queryLRCLIB({
				title: ctx.title,
				artist: ctx.artist,
				duration: ctx.duration,
				includeSynced: ctx.includeSynced,
			});
			if (!lr && ctx.artist) {
				debug?.(`lrclib: retry without artist for title="${ctx.title}"`);
				lr = await queryLRCLIB({
					title: ctx.title,
					duration: ctx.duration,
					includeSynced: ctx.includeSynced,
				});
			}
			if (!lr) return null;
			const syncType: LyricsSyncType = lr.syncedLyrics ? "line" : "plain";
			const plainFromSynced = lr.syncedLyrics ? stripLRCTags(lr.syncedLyrics) : null;
			return {
				provider: "lrclib",
				syncType,
				source: "LRCLIB",
				url: "https://lrclib.net/",
				text: lr.plainLyrics || plainFromSynced,
				synced: ctx.includeSynced ? lr.syncedLyrics : null,
				trackName: lr.trackName || ctx.title,
				artistName: lr.artistName || ctx.artist,
				albumName: lr.albumName,
				matchedBy: lr.matchedBy,
				lang: lr.language || null,
			};
		}
		case "lyricsovh": {
			debug?.(`lyrics.ovh: query artist="${ctx.artist}" title="${ctx.title}"`);
			const ovh = await queryLyricsOVH({
				artist: ctx.artist,
				title: ctx.title,
				duration: ctx.duration,
			});
			if (!ovh) return null;
			if (typeof ovh === "string") {
				return {
					provider: "lyricsovh",
					syncType: "plain",
					source: "Lyrics.ovh",
					url: `https://api.lyrics.ovh/v1/${encodeURIComponent(ctx.artist || "")}/${encodeURIComponent(ctx.title)}`,
					text: ovh,
					synced: null,
					trackName: ctx.title,
					artistName: ctx.artist,
					lang: null,
				};
			}
			return {
				provider: "lyricsovh",
				syncType: "plain",
				source: "Lyrics.ovh",
				url: ovh.url,
				text: ovh.text,
				synced: null,
				trackName: ovh.trackName || ctx.title,
				artistName: ovh.artistName || ctx.artist,
				albumName: ovh.albumName,
				matchedBy: ovh.matchedBy,
				lang: null,
				score: scoreResult(ctx, {
					title: ovh.trackName,
					artist: ovh.artistName,
					durationSec: ovh.durationSec,
					syncType: "plain",
				}),
			};
		}
		default:
			return null;
	}
}

async function queryLastWave(ctx: LyricsFetchContext): Promise<LyricsResult | null> {
	let data: any = null;
	let matchedBy = "search";

	if (ctx.isrc) {
		data = await httpGet<any>(`https://clashgram.org/v1/lyrics?isrc=${encodeURIComponent(ctx.isrc)}`);
		if (data?.lines?.length) matchedBy = "isrc";
		else data = null;
	}

	if (!data) {
		const q = [ctx.title, ctx.artist].filter(Boolean).join(" ").trim();
		if (!q) return null;
		const search = await httpGet<any>(`https://clashgram.org/v1/search?q=${encodeURIComponent(q)}&limit=5`);
		const results: any[] = Array.isArray(search?.results) ? search.results : [];
		if (!results.length) return null;

		const best = pickScoredCandidate(results, ctx, (item) => ({
			title: item?.title,
			artist: item?.artist,
			isrc: item?.isrc,
			trackId: item?.id != null ? String(item.id) : undefined,
			durationSec: typeof item?.durationMs === "number" ? item.durationMs / 1000 : undefined,
			syncType: normalizeSyncType(item?.syncType),
		}));
		if (!best) return null;

		if (best.isrc) {
			data = await httpGet<any>(`https://clashgram.org/v1/lyrics?isrc=${encodeURIComponent(best.isrc)}`);
			matchedBy = "isrc";
		} else if (best.title && best.artist) {
			const params = new URLSearchParams({ title: best.title, artist: best.artist });
			data = await httpGet<any>(`https://clashgram.org/v1/lyrics?${params}`);
		}
	}

	const rawLines: any[] = Array.isArray(data?.lines) ? data.lines : [];
	if (!rawLines.length) return null;

	const lines: LyricsLineEntry[] = rawLines.map((l) => ({
		start: Number(l.start ?? 0),
		end: typeof l.end === "number" ? l.end : undefined,
		text: String(l.text || "").trim(),
		isBg: typeof l.isBg === "boolean" ? l.isBg : undefined,
		vocalist: typeof l.vocalist === "string" ? l.vocalist : undefined,
		romanized: typeof l.romanized === "string" ? l.romanized : undefined,
		words:
			Array.isArray(l.words) ?
				l.words.map((w: any) => ({
					start: Number(w.start ?? 0),
					end: Number(w.end ?? w.start ?? 0),
					text: String(w.text || ""),
				}))
			:	undefined,
	}));

	const hasWords = lines.some((l) => l.words && l.words.length > 0);
	const syncType: LyricsSyncType =
		data.syncType === "syllable" ? "syllable"
		: data.syncType === "word" || hasWords ? "word"
		: "line";

	const text = lines
		.map((l) => l.text)
		.filter(Boolean)
		.join("\n");
	const synced = ctx.includeSynced ? formatLinesToLRC(lines) : null;
	const durationSec = typeof data.durationMs === "number" ? data.durationMs / 1000 : undefined;

	return {
		provider: "lastwave",
		syncType,
		source: "LastWave",
		url: data.isrc ? `https://clashgram.org/v1/lyrics?isrc=${encodeURIComponent(data.isrc)}` : "https://clashgram.org/",
		text,
		synced,
		lines,
		trackName: data.title || ctx.title,
		artistName: data.artist || ctx.artist,
		albumName: data.album,
		isrc: data.isrc,
		matchedBy,
		lang: null,
		score: scoreResult(ctx, {
			title: data.title,
			artist: data.artist,
			isrc: data.isrc,
			trackId: data.id != null ? String(data.id) : undefined,
			durationSec,
			syncType,
		}),
	};
}

async function queryLrcRed(ctx: LyricsFetchContext): Promise<LyricsResult | null> {
	const headers = {
		"User-Agent": USER_AGENT,
		"X-Client-ID": USER_AGENT,
	};

	let hit: any = ctx.isrc ? { isrc: ctx.isrc, title: ctx.title, artist: ctx.artist } : null;
	const matchedBy = ctx.isrc ? "isrc" : "search";

	if (!hit) {
		const q = [ctx.title, ctx.artist].filter(Boolean).join(" ").trim();
		if (!q) return null;
		const search = await httpGet<any>(`https://lrc.red/search.json?q=${encodeURIComponent(q)}`, headers);
		const hits: any[] = Array.isArray(search?.hits) ? search.hits : [];
		if (!hits.length) return null;

		hit = pickScoredCandidate(hits, ctx, (item) => ({
			title: item?.title,
			artist: item?.artist,
			isrc: item?.isrc,
			durationSec: typeof item?.duration === "number" ? item.duration : undefined,
			syncType: "word",
		}));
		if (!hit?.isrc) return null;
	}

	const rawLrc = await httpGet<string>(`https://lrc.red/s/${encodeURIComponent(hit.isrc)}.lrc`, headers);
	let parsed: {
		text: string;
		synced: string | null;
		lines: LyricsLineEntry[];
		syncType: LyricsSyncType;
		lang?: string | null;
	} | null = null;

	if (typeof rawLrc === "string" && rawLrc.trim()) {
		parsed = parseEnhancedLRC(rawLrc);
	} else {
		const rawTtml = await httpGet<string>(`https://lrc.red/s/${encodeURIComponent(hit.isrc)}.ttml`, headers);
		if (typeof rawTtml === "string" && rawTtml.trim()) {
			parsed = parseTTML(rawTtml);
		}
	}

	if (!parsed || (!parsed.text && !parsed.synced)) return null;

	return {
		provider: "lrcred",
		syncType: parsed.syncType,
		source: "lrc.red",
		url: "https://lrc.red/",
		text: parsed.text,
		synced: ctx.includeSynced ? parsed.synced : null,
		lines: parsed.lines,
		trackName: hit.title || ctx.title,
		artistName: hit.artist || ctx.artist,
		albumName: hit.album,
		isrc: hit.isrc,
		cover: typeof hit.cover === "string" ? `${hit.cover}${hit.cover.includes("?") ? "&" : "?"}size=300` : undefined,
		color: hit.color,
		matchedBy,
		lang: parsed.lang ?? null,
		score: scoreResult(ctx, {
			title: hit.title,
			artist: hit.artist,
			isrc: hit.isrc,
			durationSec: typeof hit.duration === "number" ? hit.duration : undefined,
			syncType: parsed.syncType,
		}),
	};
}

async function queryAMLL(ctx: LyricsFetchContext): Promise<LyricsResult | null> {
	let payload: any = null;
	let matchedBy = "search";

	const directParams: Array<[string, string | undefined, string]> = [
		["isrc", ctx.isrc, "isrc"],
		["spotifyId", ctx.platformIds?.spotifyId, "spotifyId"],
		["appleMusicId", ctx.platformIds?.appleMusicId, "appleMusicId"],
		["ncmMusicId", ctx.platformIds?.ncmMusicId, "ncmMusicId"],
		["qqMusicId", ctx.platformIds?.qqMusicId, "qqMusicId"],
	];
	for (const [param, value, sourceTag] of directParams) {
		if (!value) continue;
		const direct = await httpGet<any>(`https://api.amll.dev/v1/lyrics/get?${param}=${encodeURIComponent(value)}`);
		if (direct?.status === 200 && typeof direct?.data?.lyrics === "string" && direct.data.lyrics.trim()) {
			payload = direct.data;
			matchedBy = sourceTag;
			break;
		}
	}

	if (!payload) {
		if (!ctx.title) return null;

		const buildUrl = (withArtist: boolean) => {
			const params = new URLSearchParams({ musicName: ctx.title });
			if (withArtist && ctx.artist) params.set("artistName", ctx.artist);
			return `https://api.amll.dev/v1/lyrics/search?${params.toString()}`;
		};

		let search = await httpGet<any>(buildUrl(true));
		let items: any[] =
			Array.isArray(search?.data?.items) ? search.data.items
			: Array.isArray(search?.data) ? search.data
			: [];
		if (!items.length && ctx.artist) {
			search = await httpGet<any>(buildUrl(false));
			items =
				Array.isArray(search?.data?.items) ? search.data.items
				: Array.isArray(search?.data) ? search.data
				: [];
		}
		if (!items.length) return null;

		const best = pickScoredCandidate(items, ctx, (item) => ({
			title: Array.isArray(item?.musicNames) ? item.musicNames[0] : item?.musicName,
			artist: Array.isArray(item?.artistNames) ? item.artistNames.join(", ") : item?.artistName,
			isrc: Array.isArray(item?.isrcs) ? item.isrcs[0] : item?.isrc,
			trackIds: [
				...(Array.isArray(item?.spotifyIds) ? item.spotifyIds : []),
				...(Array.isArray(item?.appleMusicIds) ? item.appleMusicIds : []),
				...(Array.isArray(item?.ncmMusicIds) ? item.ncmMusicIds : []),
				...(Array.isArray(item?.qqMusicIds) ? item.qqMusicIds : []),
			].map(String),
			syncType: "word",
		}));
		if (!best?.id) return null;

		const detail = await httpGet<any>(`https://api.amll.dev/v1/lyrics/get?id=${encodeURIComponent(String(best.id))}`);
		payload = detail?.data;
	}

	const ttml = payload?.lyrics;
	if (typeof ttml !== "string" || !ttml.trim()) return null;

	const parsed = parseTTML(ttml);
	if (!parsed.text && !parsed.synced) return null;

	const trackName = (Array.isArray(payload.musicNames) ? payload.musicNames[0] : undefined) || ctx.title;
	const artistName = (Array.isArray(payload.artistNames) ? payload.artistNames.join(", ") : undefined) || ctx.artist;
	const albumName = Array.isArray(payload.albumNames) ? payload.albumNames[0] : undefined;
	const isrc = Array.isArray(payload.isrcs) ? payload.isrcs[0] : undefined;
	const candidateIds = [
		...(Array.isArray(payload.spotifyIds) ? payload.spotifyIds : []),
		...(Array.isArray(payload.appleMusicIds) ? payload.appleMusicIds : []),
		...(Array.isArray(payload.ncmMusicIds) ? payload.ncmMusicIds : []),
		...(Array.isArray(payload.qqMusicIds) ? payload.qqMusicIds : []),
	].map(String);

	return {
		provider: "amll",
		syncType: parsed.syncType,
		source: "AMLL",
		url: "https://amll.dev/",
		text: parsed.text,
		synced: ctx.includeSynced ? parsed.synced : null,
		lines: parsed.lines,
		trackName,
		artistName,
		albumName,
		isrc,
		matchedBy: ctx.isrc && isrc === ctx.isrc ? "isrc" : matchedBy,
		lang: parsed.lang ?? null,
		score: scoreResult(ctx, {
			title: trackName,
			artist: artistName,
			isrc,
			trackIds: candidateIds,
			syncType: parsed.syncType,
		}),
	};
}

async function queryLyricsDB(ctx: LyricsFetchContext): Promise<LyricsResult | null> {
	const urls: Array<{ reqUrl: string; matchedBy: string }> = [];

	if (ctx.url && isSupportedLyricsDBUrl(ctx.url)) {
		urls.push({
			reqUrl: `https://lyricsdb.kollod.dev/api/lyrics?url=${encodeURIComponent(ctx.url)}&format=ttml&translation=none&pronunciation=none`,
			matchedBy: "url",
		});
	}
	if (ctx.isrc) {
		urls.push({
			reqUrl: `https://lyricsdb.kollod.dev/api/lyrics?platform=isrc&id=${encodeURIComponent(ctx.isrc)}&format=ttml&translation=none&pronunciation=none`,
			matchedBy: "isrc",
		});
	}
	const q = [ctx.title, ctx.artist].filter(Boolean).join(" ").trim();
	if (q) {
		urls.push({
			reqUrl: `https://lyricsdb.kollod.dev/api/lyrics?q=${encodeURIComponent(q)}&format=ttml&translation=none&pronunciation=none`,
			matchedBy: "search",
		});
	}

	for (const attempt of urls) {
		const raw = await httpGet<string>(attempt.reqUrl);
		if (typeof raw !== "string" || !raw.includes("<tt")) continue;
		const parsed = parseTTML(raw);
		if (!parsed.text && !parsed.synced) continue;

		return {
			provider: "lyricsdb",
			syncType: parsed.syncType,
			source: "LyricsDB",
			url: "https://lyricsdb.kollod.dev/",
			text: parsed.text,
			synced: ctx.includeSynced ? parsed.synced : null,
			lines: parsed.lines,
			trackName: ctx.title,
			artistName: ctx.artist,
			isrc: ctx.isrc,
			matchedBy: attempt.matchedBy,
			lang: parsed.lang ?? null,
			score: scoreResult(ctx, {
				title: ctx.title,
				artist: ctx.artist,
				isrc: ctx.isrc,
				trackIdMatched: attempt.matchedBy === "url" || attempt.matchedBy === "isrc",
				syncType: parsed.syncType,
			}),
		};
	}

	return null;
}

async function queryLRCLIB(input: { title: string; artist?: string; duration?: number | null; includeSynced: boolean }) {
	const params: Record<string, string> = {};
	if (input.title) params["track_name"] = input.title;
	if (input.artist) params["artist_name"] = input.artist;
	if (typeof input.duration === "number" && Number.isFinite(input.duration)) {
		params["duration"] = String(Math.round(input.duration));
	}

	const qs = new URLSearchParams(params).toString();
	const url = `https://lrclib.net/api/search?${qs}`;
	const res = (await httpGet<any[]>(url)) ?? [];

	const items: any[] = Array.isArray(res) ? res : [];
	if (!items.length) {
		const q = [input.artist, input.title].filter(Boolean).join(" ");
		if (!q) return null;
		const fuzzy = (await httpGet<any[]>(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`)) ?? [];
		if (!fuzzy?.length) return null;
		return pickBestLRCLIB(fuzzy, !!input.includeSynced);
	}

	return pickBestLRCLIB(items, !!input.includeSynced);
}

async function queryLyricsOVH(input: { artist?: string; title: string; duration?: number | null }): Promise<
	| string
	| {
			text: string;
			trackName?: string;
			artistName?: string;
			albumName?: string;
			durationSec?: number;
			url: string;
			matchedBy: string;
	  }
	| null
> {
	const rawArtist = (input.artist || "").trim();
	const rawTitle = (input.title || "").trim();
	if (!rawTitle) return null;

	const searchTerms = [[rawTitle, rawArtist].filter(Boolean).join(" "), rawTitle].filter(
		(v, i, arr) => Boolean(v) && arr.indexOf(v) === i,
	);

	let matchedArtist = "";
	let matchedTitle = "";
	let matchedAlbum: string | undefined;
	let matchedDuration: number | undefined;
	let matchedBy = "direct";

	for (const term of searchTerms) {
		const suggest = await httpGet<any>(`https://api.lyrics.ovh/suggest/${encodeURIComponent(term)}`);
		const items: any[] = Array.isArray(suggest?.data) ? suggest.data : [];
		if (!items.length) continue;

		const best = pickScoredCandidate(
			items,
			{
				title: rawTitle,
				artist: rawArtist,
				duration: input.duration ?? null,
				trackIds: [],
			},
			(item) => ({
				title: item?.title,
				artist: item?.artist?.name,
				durationSec: typeof item?.duration === "number" ? item.duration : undefined,
				syncType: "plain",
			}),
		);

		if (best?.artist?.name && best?.title) {
			matchedArtist = String(best.artist.name).trim();
			matchedTitle = String(best.title).trim();
			matchedAlbum = best?.album?.title;
			matchedDuration = typeof best?.duration === "number" ? best.duration : undefined;
			matchedBy = "suggest";
			break;
		}
	}

	if (!matchedArtist || !matchedTitle) {
		if (!rawArtist) return null;
		matchedArtist = rawArtist;
		matchedTitle = rawTitle;
	}

	const url = `https://api.lyrics.ovh/v1/${encodeURIComponent(matchedArtist)}/${encodeURIComponent(matchedTitle)}`;
	const data = await httpGet<any>(url);
	const raw = data?.lyrics as string | undefined;
	if (!raw || typeof raw !== "string") return null;

	return {
		text: raw.replace(/\r\n/g, "\n").trim(),
		trackName: matchedTitle,
		artistName: matchedArtist,
		albumName: matchedAlbum,
		durationSec: matchedDuration,
		url: "https://lyrics.ovh/",
		matchedBy,
	};
}
