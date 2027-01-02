import type { Player, PlayerManager } from "ziplayer";

/** Supported lyrics providers */
export type LyricsProvider = "lastwave" | "lrcred" | "amll" | "lyricsdb" | "lrclib" | "lyricsovh";

/** Sync granularity of returned lyrics */
export type LyricsSyncType = "syllable" | "word" | "line" | "plain";

/** Word or syllable timing entry */
export interface LyricsWord {
	start: number;
	end: number;
	text: string;
}

/** Structured lyric line entry */
export interface LyricsLineEntry {
	start: number;
	end?: number;
	text: string;
	words?: LyricsWord[];
	isBg?: boolean;
	vocalist?: string;
	translation?: string;
	romanized?: string;
}

/**
 * Configuration options for the lyrics extension.
 */
export interface LyricsOptions {
	/** Lyrics provider to use (default: "auto") */
	provider?: "auto" | LyricsProvider | readonly LyricsProvider[];
	/** Whether to prefer LRC (synced) lyrics if available (default: true) */
	includeSynced?: boolean;
	/** Whether to automatically fetch lyrics when a track starts (default: true) */
	autoFetchOnTrackStart?: boolean;
	/** Whether to clean noisy suffixes from track titles (default: true) */
	sanitizeTitle?: boolean;
	/** Maximum length for lyrics text (default: 32000) */
	maxLength?: number;
}

/**
 * Result object containing lyrics information and metadata.
 */
export interface LyricsResult {
	/** The provider that supplied the lyrics */
	provider: LyricsProvider;
	/** Sync granularity of the lyrics */
	syncType?: LyricsSyncType;
	/** Human-readable source name */
	source?: string;
	/** Provider credit / homepage URL to link back to wherever lyrics data is shown */
	url?: string;
	/** Plain lyrics text */
	text?: string | null;
	/** LRC (synced) lyrics if available */
	synced?: string | null;
	/** Structured lines with optional word/syllable timings */
	lines?: LyricsLineEntry[];
	/** Current line for per-line updates with synced lyrics */
	current?: string | null;
	/** Previous line for per-line updates */
	previous?: string | null;
	/** Next line for per-line updates */
	next?: string | null;
	/** Current line index for synced lyrics */
	lineIndex?: number;
	/** Current time in milliseconds for synced lyrics */
	timeMs?: number;
	/** Track name as matched by the provider */
	trackName?: string;
	/** Artist name as matched by the provider */
	artistName?: string;
	/** Album name as matched by the provider */
	albumName?: string;
	/** ISRC if available */
	isrc?: string;
	/** Cover artwork URL if available */
	cover?: string;
	/** Accent color if available */
	color?: string;
	/** Match confidence score (0-100) */
	score?: number;
	/** How the match was made (e.g., "exact", "fuzzy") */
	matchedBy?: string;
	/** Language of the lyrics if detected */
	lang?: string | null;
}

export interface LyricsLine {
	timeMs: number;
	text: string;
}

export interface LyricsSchedule {
	trackKey: string;
	timer: NodeJS.Timeout | null;
	basePositionMs: number;
	basePlayerMs: number;
	anchoredAt: number;
	pausedAt?: number;
	speed: number;
	lines: LyricsLine[];
	nextIndex: number;
	lastEmittedIndex: number;
	result: LyricsResult;
}

export interface LyricsPlayerBinding {
	manager?: PlayerManager;
	pendingFetchKey?: string;
	unsubscribers: Array<() => void>;
	busUnsubscribers: Array<() => void>;
}

export interface PlatformIds {
	spotifyId?: string;
	appleMusicId?: string;
	ncmMusicId?: string;
	qqMusicId?: string;
}

export interface LyricsFetchContext {
	title: string;
	artist: string;
	duration: number | null;
	isrc?: string;
	trackIds: string[];
	platformIds?: PlatformIds;
	url?: string;
	includeSynced: boolean;
}
