import type { LyricsSyncType } from "./types";

export function pickScoredCandidate<T>(
	items: T[],
	ctx: { title: string; artist: string; duration: number | null; isrc?: string; trackIds: string[] },
	extract: (item: T) => {
		title?: string;
		artist?: string;
		isrc?: string;
		trackId?: string;
		trackIds?: string[];
		durationSec?: number;
		syncType?: LyricsSyncType;
	},
): T | null {
	if (!items.length) return null;
	let best = items[0];
	let bestScore = -1;
	for (const item of items) {
		const score = scoreResult(ctx, extract(item));
		if (score > bestScore) {
			bestScore = score;
			best = item;
		}
	}
	return best;
}

export function scoreResult(
	ctx: { title: string; artist: string; duration: number | null; isrc?: string; trackIds: string[] },
	candidate: {
		title?: string;
		artist?: string;
		isrc?: string;
		trackId?: string;
		trackIds?: string[];
		trackIdMatched?: boolean;
		durationSec?: number;
		syncType?: LyricsSyncType;
	},
): number {
	// 1. ISRC / track ID match (35%)
	let idScore = 0;
	const normCtxIsrc = ctx.isrc?.trim().toUpperCase();
	const normCandIsrc = candidate.isrc?.trim().toUpperCase();
	const candIds = new Set<string>([candidate.trackId, ...(candidate.trackIds || [])].filter((v): v is string => Boolean(v)));
	if (
		candidate.trackIdMatched ||
		(normCtxIsrc && normCandIsrc && normCtxIsrc === normCandIsrc) ||
		ctx.trackIds.some((id) => candIds.has(id))
	) {
		idScore = 35;
	}

	// 2. Title + Artist match (25%)
	const titleSim = textSimilarity(ctx.title, candidate.title || "");
	const artistSim =
		ctx.artist ? textSimilarity(ctx.artist, candidate.artist || "")
		: candidate.artist ? 0.5
		: 0.5;
	const metaScore = (titleSim * 0.6 + artistSim * 0.4) * 25;

	// 3. Sync quality (25%): syllable > word > line > plain
	const syncWeights: Record<LyricsSyncType, number> = {
		syllable: 25,
		word: 20,
		line: 12.5,
		plain: 5,
	};
	const syncScore = syncWeights[candidate.syncType || "plain"] ?? 5;

	// 4. Duration match (15%)
	let durationScore = 7.5;
	if (typeof ctx.duration === "number" && typeof candidate.durationSec === "number" && candidate.durationSec > 0) {
		const diff = Math.abs(ctx.duration - candidate.durationSec);
		if (diff <= 2) durationScore = 15;
		else if (diff <= 5) durationScore = 12;
		else if (diff <= 10) durationScore = 8;
		else if (diff <= 20) durationScore = 4;
		else durationScore = 0;
	}

	return Math.round((idScore + metaScore + syncScore + durationScore) * 100) / 100;
}

export function textSimilarity(a: string, b: string): number {
	const na = normalizeMatchText(a);
	const nb = normalizeMatchText(b);
	if (!na || !nb) return 0;
	if (na === nb) return 1;
	if (na.includes(nb) || nb.includes(na)) return 0.85;

	const ta = new Set(na.split(" ").filter(Boolean));
	const tb = new Set(nb.split(" ").filter(Boolean));
	if (!ta.size || !tb.size) return 0;
	let overlap = 0;
	for (const token of ta) {
		if (tb.has(token)) overlap++;
	}
	return (2 * overlap) / (ta.size + tb.size);
}

export function normalizeMatchText(s: string): string {
	return s
		.toLowerCase()
		.normalize("NFKC")
		.replace(/[^\p{L}\p{N}\s]+/gu, " ")
		.replace(/\s+/g, " ")
		.trim();
}

export function pickBestLRCLIB(items: any[], preferSynced: boolean) {
	if (!items?.length) return null;
	let best = items[0];
	if (preferSynced) {
		const withSynced = items.find((i) => !!i?.syncedLyrics);
		if (withSynced) best = withSynced;
	}
	return {
		trackName: best?.trackName ?? best?.track_name,
		artistName: best?.artistName ?? best?.artist_name,
		albumName: best?.albumName ?? best?.album_name,
		language: best?.language ?? best?.lang ?? null,
		matchedBy: best?.matchedBy ?? best?.matched_by,
		plainLyrics: best?.plainLyrics ?? best?.plain_lyrics ?? null,
		syncedLyrics: best?.syncedLyrics ?? best?.synced_lyrics ?? null,
	};
}
