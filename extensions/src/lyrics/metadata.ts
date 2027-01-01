import type { Track } from "ziplayer";
import { normalizeMatchText } from "./scoring";
import type { PlatformIds } from "./types";

export function getTrackKey(track: Track): string {
	return track?.id || track?.url || track?.title || "";
}

export function getPlaybackSpeed(filters?: Array<{ ffmpegFilter?: string }>): number {
	let speed = 1;
	for (const f of filters ?? []) {
		const expr = f?.ffmpegFilter;
		if (!expr) continue;
		for (const m of expr.matchAll(/\batempo\s*=\s*([0-9]+(?:\.[0-9]+)?)/gi)) {
			const v = Number(m[1]);
			if (Number.isFinite(v) && v > 0) speed *= v;
		}
		for (const m of expr.matchAll(/\basetrate\s*=\s*([0-9]+(?:\.[0-9]+)?)\s*\*\s*([0-9]+(?:\.[0-9]+)?)/gi)) {
			const v = Number(m[2]);
			if (Number.isFinite(v) && v > 0) speed *= v;
		}
	}
	return Number.isFinite(speed) && speed > 0 ? speed : 1;
}

export function trunc(s: string, n = 60): string {
	if (!s) return "";
	return s.length > n ? s.slice(0, n) + "..." : s;
}

export function extractISRC(track: Track): string | undefined {
	const meta = (track.metadata || {}) as Record<string, any>;
	const raw = meta.isrc || (track as any).isrc || meta.externalIds?.isrc;
	return typeof raw === "string" && raw.trim() ? raw.trim().toUpperCase() : undefined;
}

export function extractPlatformIds(track: Track): PlatformIds {
	const meta = (track.metadata || {}) as Record<string, any>;
	const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
	const spotifyFromUrl = track.url?.match(/open\.spotify\.com\/track\/([A-Za-z0-9]+)/)?.[1];
	return {
		spotifyId: str(meta.spotifyId) || spotifyFromUrl,
		appleMusicId: str(meta.appleMusicId),
		ncmMusicId: str(meta.ncmMusicId),
		qqMusicId: str(meta.qqMusicId),
	};
}

export function extractTrackIds(track: Track): string[] {
	const meta = (track.metadata || {}) as Record<string, any>;
	const ids = new Set<string>();
	for (const val of [track.id, meta.spotifyId, meta.appleMusicId, meta.ncmMusicId, meta.qqMusicId, meta.youtubeId]) {
		if (typeof val === "string" && val.trim()) ids.add(val.trim());
	}
	if (track.url) {
		const yt = track.url.match(/(?:v=|youtu\.be\/)([A-Za-z0-9_-]{11})/);
		if (yt?.[1]) ids.add(yt[1]);
		const sp = track.url.match(/open\.spotify\.com\/track\/([A-Za-z0-9]+)/);
		if (sp?.[1]) ids.add(sp[1]);
	}
	return [...ids];
}

export function isSupportedLyricsDBUrl(url: string): boolean {
	return /(?:youtube\.com|youtu\.be|open\.spotify\.com|music\.apple\.com|deezer\.com|music\.163\.com|y\.qq\.com)/i.test(url);
}

export function resolveTrackQuery(
	track: Track,
	rawTitle: string,
	meta: Record<string, any>,
	sanitizeTitle: boolean,
): { artist: string; title: string } {
	const music = meta.music && typeof meta.music === "object" ? (meta.music as Record<string, any>) : undefined;
	const metaArtists =
		Array.isArray(meta.artists) ?
			meta.artists
				.map((a: any) => (typeof a === "string" ? a.trim() : a?.name?.trim()))
				.filter(Boolean)
				.join(", ")
		:	undefined;

	if (music) {
		const musicArtists =
			Array.isArray(music.artists) ?
				music.artists
					.map((a: any) => (typeof a === "string" ? a.trim() : a?.name?.trim()))
					.filter(Boolean)
					.join(", ")
			:	undefined;
		const musicArtist = (typeof music.artist === "string" && music.artist.trim()) || musicArtists || "";
		const musicTitle =
			(typeof music.cleanTitle === "string" && music.cleanTitle.trim()) ||
			(typeof music.title === "string" && music.title.trim()) ||
			"";

		if (music.source === "youtube_music" && musicTitle) {
			const finalTitle = sanitizeTitle ? cleanTitle(musicTitle) || musicTitle : musicTitle;
			const finalArtist = musicArtist.replace(/\s*-\s*Topic$/i, "").trim();
			return { title: finalTitle, artist: finalArtist };
		}

		if (musicTitle) {
			const fallbackAuthor =
				musicArtist ||
				metaArtists ||
				(typeof meta.author === "string" && meta.author !== music.channel ? meta.author : undefined);
			return deriveArtistAndTitle(musicTitle, fallbackAuthor, sanitizeTitle);
		}
	}

	const fallbackAuthor = metaArtists || (meta.author as string | undefined) || (track.author as string | undefined);
	return deriveArtistAndTitle(rawTitle, fallbackAuthor, sanitizeTitle);
}

export function isNoiseSegment(segment: string): boolean {
	const s = segment.trim();
	if (!s) return true;
	return /^(?:album\b|track\s*(?:no\.?|#)?\s*\d+|disc\s*\d+|cd\s*\d+|ep\b|ost\b|official\s+(?:music\s+)?(?:video|audio)|lyric(?:s)?\s+video|mv\b|full\b|hd\b|4k\b|(?:type\s+)?beat\b|bản\s+(?:beat|full|đầy\s+đủ|gốc|remix|cover|live|acoustic|lofi)\b|instrumental\b|karaoke\b|off\s*vocal\b|no\s*vocal\b|backing\s*track\b|playback\b|nhạc\s+(?:nền|không\s+lời|trẻ|remix|tiktok|tik\s*tok|sàn|bay|chill|lofi|buồn|tâm\s+trạng|hay|hot|mới|phim)\b|bxh\b|top\s+\d+\b|tuyển\s+tập\b|liên\s+khúc\b|nonstop\b|vinahouse\b|triệu\s+view\b|vietsub\b|tone\s+(?:nam|nữ)\b|sped\s*up\b|speed\s*up\b|slowed\b|nightcore\b)/i.test(
		s,
	);
}

export function segmentMatchesArtist(segment: string, artist: string): boolean {
	const normSeg = normalizeMatchText(segment);
	const normArt = normalizeMatchText(artist);
	if (!normSeg || !normArt) return false;
	return normSeg === normArt || normSeg.includes(normArt) || normArt.includes(normSeg);
}

export function deriveArtistAndTitle(rawTitle: string, metadataAuthor?: string, sanitizeTitle = true) {
	let artist = (metadataAuthor || "").trim();
	let title = String(rawTitle || "").trim();

	// Clean common channel suffixes
	if (artist.endsWith(" - Topic")) artist = artist.replace(/\s*-\s*Topic$/i, "");

	if (sanitizeTitle && title.includes("|")) {
		const segments = title
			.split(/\s*\|\s*/)
			.map((seg) => cleanTitle(seg))
			.filter((seg) => seg && !isNoiseSegment(seg));

		if (segments.length >= 2) {
			if (artist) {
				const nonArtist = segments.filter((seg) => !segmentMatchesArtist(seg, artist));
				if (nonArtist.length > 0) {
					title = nonArtist[0];
				} else {
					title = segments[0];
				}
			} else {
				artist = segments[0];
				title = segments[1];
			}
			return { artist: artist.trim(), title: title.trim() };
		}
		if (segments.length === 1) {
			title = segments[0];
		}
	}

	if (sanitizeTitle) {
		title = cleanTitle(title);
	}

	// If author missing, try split pattern "Artist - Title"
	if (!artist && /\s-\s/.test(rawTitle)) {
		const [maybeArtist, maybeTitle] = rawTitle.split(/\s-\s/, 2);
		if (maybeArtist && maybeTitle) {
			artist = maybeArtist.trim();
			title = sanitizeTitle ? cleanTitle(maybeTitle) : maybeTitle.trim();
		}
	}

	// Final pass trims
	artist = artist.trim();
	title = title.trim();
	return { artist, title };
}

export function cleanTitle(t: string): string {
	let s = t.normalize("NFKC").replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, " ");
	// Strip parenthetical/bracketed tags
	s = s.replace(/\s*(?:\([^()]*\)|\[[^\[\]]*\]|\{[^{}]*\})\s*/g, " ");
	// Strip trailing "- Track No.4", "- Remaster...", "- Official Video", "- Beat...", "- BXH / Top..." suffixes
	s = s.replace(
		/\s+-\s+(?:track\s*(?:no\.?|#)?\s*\d+|(?:\d{4}\s+)?(?:digital\s+)?remaster(?:ed)?(?:\s+\d{4})?|official\s+(?:music\s+)?(?:video|audio)|lyric(?:s)?\s+video|mv|visualizer|(?:type\s+)?beat(?:\s+.*)?|bản\s+(?:beat|full|đầy\s+đủ|gốc|remix|cover|live|acoustic|lofi)(?:\s+.*)?|instrumental|karaoke|off\s*vocal|no\s*vocal|backing\s*track|playback|nhạc\s+(?:nền|không\s+lời|trẻ|remix|tiktok|tik\s*tok|sàn|bay|chill|lofi|buồn|tâm\s+trạng|hay|hot|mới|phim)(?:\s+.*)?|bxh(?:\s+.*)?|top\s+\d+(?:\s+.*)?|tuyển\s+tập(?:\s+.*)?|liên\s+khúc(?:\s+.*)?|nonstop(?:\s+.*)?|vinahouse(?:\s+.*)?|tone\s+(?:nam|nữ)|sped\s*up|speed\s*up|slowed(?:\s*(?:\+|&)?\s*reverb)?|nightcore)\s*$/i,
		"",
	);
	// Strip standalone media, quality, beat/karaoke, and Vietnamese compilation/remix labels
	s = s.replace(
		/\b(?:official\s+(?:music\s+)?video|official\s+audio|lyric(?:s)?\s+video|music\s+video|lyrics?|visualizer|audio\s+only|full\s+(?:album|mv|audio|video|beat|hd)|mv|hd|4k|vietsub|type\s+beat|bản\s+(?:beat|full|đầy\s+đủ|gốc|remix|cover|live|acoustic|lofi)|beat\s+(?:chuẩn|gốc|karaoke|remix|acoustic|tone\s+(?:nam|nữ))|instrumental|karaoke|off\s*vocal|no\s*vocal|backing\s*track|playback|nhạc\s+(?:nền|không\s+lời|trẻ|remix|tiktok|tik\s*tok|sàn|bay|chill|lofi|buồn|tâm\s+trạng|hay(?:\s+nhất)?|hot|mới(?:\s+nhất)?|phim)|bxh|top\s+\d+|tuyển\s+tập|liên\s+khúc|nonstop|vinahouse|tik\s*tok|triệu\s+view|hay\s+nhất(?:\s+hiện\s+nay)?|mới\s+nhất(?:\s+hiện\s+nay)?|tone\s+(?:nam|nữ)|sped\s*up|speed\s*up|slowed(?:\s*(?:\+|&)?\s*reverb)?|nightcore)\b/gi,
		"",
	);
	// Strip trailing "beat" or standalone "remix" / year suffix left at the end
	s = s.replace(/\s+\b(?:beat|remix)\b(?:\s+\d{4})?\s*$/i, "");
	// Strip trailing featuring clauses
	s = s.replace(/\b(?:ft\.?|feat\.?|featuring)\s+[^|\-–]+/gi, "");
	// Normalize separators and trim edges
	s = s
		.replace(/[|•·~]+/g, " ")
		.replace(/\s{2,}/g, " ")
		.replace(/^[\s\-]+|[\s\-]+$/g, "")
		.trim();
	return s;
}

export function normalizeDuration(d: number | undefined): number | null {
	if (typeof d === "number") {
		// Most tracks store seconds; some may store ms if extremely large
		if (d > 0 && d < 1000 * 60 * 60) return Math.round(d);
		if (d > 1000) return Math.round(d / 1000);
	}
	return null;
}
