import { BasePlugin, Track, SearchResult, StreamInfo, Player } from "ziplayer";
import { EnabledTrackTypes } from "googlevideo/utils";
import type { VideoFormatPreferences, AudioFormatPreferences } from "googlevideo/sabr-stream";

import { Innertube, Log, UniversalCache, Platform, type Types } from "youtubei.js";
import { createSabrStream, createSabrVideoStream } from "./utils/sabr-stream-factory.js";
import { webStreamToNodeStream } from "./utils/stream-converter.js";
import { mintYouTubePoToken } from "./utils/youtube-botguard.js";
import { Readable } from "stream";
import { createPluginDebugLogger } from "./utils/debugLog.js";
// import { Logger, LogLevel } from "googlevideo/utils";
// Logger.getInstance().setLogLevels(LogLevel.ALL);
/**
 * YouTube VM shim
 * This allows the SABR stream to execute YouTube's custom JavaScript for deciphering signatures and generating tokens
 */
Platform.shim.eval = async (data: Types.BuildScriptResult) => new Function(data.output)();

export interface YouTubeMusicMetadata {
	title: string;
	artists: string[];
	artist?: string;
	channel?: string;
	source: "youtube_music" | "youtube";
}

export interface PluginOptions {
	player?: Player;
	debug?: (message?: any, ...optionalParams: any[]) => any;
	client?: Innertube;
	searchLimit?: number;
	clientType?: Types.InnerTubeClient;
	searchClientType?: Types.InnerTubeClient;
	/**
	 * Prefer direct format URL download over SABR when `false` is not set.
	 * @default false
	 */
	preferYoutubei?: boolean;
	/**
	 * Downloads the non-live audio stream in the background while streaming to the player
	 * as soon as the first chunk arrives. Enabled by default (`true`) to prevent mid-track
	 * `ERR_STREAM_PREMATURE_CLOSE` interruptions without delaying playback start.
	 * Set to `false` to disable background buffering.
	 */
	downloadFullStream?: boolean;
	/**
	 * Minimum bytes to buffer before returning the stream when `downloadFullStream` is enabled.
	 * Defaults to `3145728` (3 MB), matching SABR's default audio high-water mark, so the player
	 * receives a large first burst while the rest continues downloading in the background.
	 */
	initialBufferBytes?: number;
	/**
	 * If the upstream goes quiet for this many ms after data has started arriving (e.g. SABR finished
	 * its fast initial burst and is waiting on `backoffTimeMs`) before `initialBufferBytes` is reached,
	 * the stream is returned to the player right away with what is buffered, and the download keeps
	 * going in the background. Defaults to `1500`. Set to `0` to disable.
	 */
	burstIdleMs?: number;
	videoPreferences?: Partial<VideoFormatPreferences>;
	audioPreferences?: Partial<AudioFormatPreferences>;
	fallbackStream?: (track: Track) => Promise<StreamInfo>;
	fistStream?: (track: Track) => Promise<StreamInfo>;
}

/**
 * A plugin for handling YouTube audio content including videos, playlists, and search functionality.
 *
 * This plugin provides comprehensive support for:
 * - YouTube video URLs (youtube.com, youtu.be, music.youtube.com)
 * - YouTube playlist URLs and dynamic mixes
 * - YouTube search queries
 * - Audio stream extraction from YouTube videos
 * - Related track recommendations
 *
 * @example
 * const youtubePlugin = new YouTubePlugin();
 *
 * // Add to PlayerManager
 * const manager = new PlayerManager({
 *   plugins: [youtubePlugin]
 * });
 *
 * // Search for videos
 * const result = await youtubePlugin.search("Never Gonna Give You Up", "user123");
 *
 * // Get audio stream
 * const stream = await youtubePlugin.getStream(result.tracks[0]);
 *
 * @since 1.0.0
 */
export class YouTubePlugin extends BasePlugin {
	name = "youtube";
	version = "1.2.0";
	priority = 10; // Higher priority to handle YouTube URLs before more generic plugins

	private client!: Innertube;
	private ready: Promise<void>;
	private player: Player | undefined;
	private manager:
		{ bus?: { logLine(level: "debug" | "warn" | "error", message: string, meta?: Record<string, unknown>): void } } | undefined;
	private options: PluginOptions;
	/** Used only when no `options.player` is bound; see debug(). */
	private readonly fallbackDebugLogger: (message?: any, ...optionalParams: any[]) => void;
	/** Optional resume/length hints keyed by raw upstream Readable so StreamInfo stays clean. */
	private readonly streamResumeHints = new WeakMap<
		Readable,
		{
			expectedLength?: number;
			resumeFrom?: (offsetBytes: number, signal?: AbortSignal) => Promise<Readable>;
		}
	>();
	/**
	 * Creates a new YouTubePlugin instance.
	 *
	 * The plugin will automatically initialize YouTube clients for both video playback
	 * and search functionality. Initialization is asynchronous and handled internally.
	 *
	 * @example
	 * const plugin = new YouTubePlugin();
	 * // Plugin is ready to use after initialization completes
	 */
	constructor(options?: PluginOptions) {
		super();
		this.player = options?.player ?? undefined;
		this.options = options ?? {};
		this.fallbackDebugLogger = createPluginDebugLogger("YouTubePlugin", options?.debug);
		this.ready = this.init();
	}

	/** Binds the shared plugin instance to a manager for routed debug logging. */
	bindManager(manager: {
		bus?: { logLine(level: "debug" | "warn" | "error", message: string, meta?: Record<string, unknown>): void };
	}): void {
		this.manager = manager;
	}

	private async init(): Promise<void> {
		this.client =
			this.options.client ??
			(await Innertube.create({
				cache: new UniversalCache(true),

				client_type: this.options.clientType || "WEB",
				// retrieve_player: false,
			} as any));
		Log.setLevel(0);
	}

	private debug(message?: any, ...optionalParams: any[]): void {
		if (typeof this.options.debug === "function") {
			this.fallbackDebugLogger(message, ...optionalParams);
			return;
		}
		const text =
			message === undefined ? ""
			: typeof message === "string" ? message
			: String(message);
		const bus = this.manager?.bus ?? this.player?.bus;
		if (bus) {
			bus.logLine("debug", `[YouTubePlugin] ${text}`.trimEnd(), optionalParams.length ? { args: optionalParams } : undefined);
			return;
		}
		this.fallbackDebugLogger(message, ...optionalParams);
	}

	private throwIfAborted(signal?: AbortSignal): void {
		if (!signal?.aborted) return;

		throw signal.reason ?? new DOMException("The operation was aborted", "AbortError");
	}
	private isMusicBasicInfo(basicInfo: any): boolean {
		const category = typeof basicInfo?.category === "string" ? basicInfo.category.trim().toLowerCase() : "";
		return category === "music";
	}

	private async resolveFeedTracksWithMusicPriority(
		feed: any[],
		requestedBy: string,
		options?: { listId?: string; fallbackToLightweight?: boolean; excludedIds?: Set<string> },
	): Promise<Track[]> {
		const resolved = await Promise.all(
			feed.map(async (item: any) => {
				const id = [
					item?.id,
					item?.video_id,
					item?.videoId,
					item?.content_id,
					item?.identifier,
					item?.basic_info?.id,
					item?.basic_info?.video_id,
					item?.basic_info?.videoId,
					item?.basic_info?.content_id,
				].find((v) => v !== undefined && v !== null && v !== "");
				if (id && options?.excludedIds?.has(String(id))) return null;

				if (id) {
					try {
						const info: any = await this.client.getInfo(id, { client: this.options.searchClientType || "WEB" });
						if (info?.basic_info) {
							return {
								track: this.buildTrack(info.basic_info, requestedBy, { playlist: options?.listId }),
								isMusic: this.isMusicBasicInfo(info.basic_info),
							};
						}
					} catch (error) {
						this.debug(`Falling back for ${id}:`, error);
					}
				}

				if (options?.fallbackToLightweight ?? true) {
					return {
						track: this.buildTrack(item, requestedBy, { playlist: options?.listId }),
						isMusic: false,
					};
				}
				return null;
			}),
		);

		const musicTracks: Track[] = [];
		const otherTracks: Track[] = [];
		for (const entry of resolved) {
			if (!entry) continue;
			if (entry.isMusic) musicTracks.push(entry.track);
			else otherTracks.push(entry.track);
		}
		return [...musicTracks, ...otherTracks];
	}

	private async getMusicUpNextTracks(
		videoId: string,
		requestedBy: string,
		options?: {
			listId?: string;
			includeAnchor?: boolean;
			excludedIds?: Set<string>;
			excludedUrls?: Set<string>;
			offset?: number;
			limit?: number;
		},
	): Promise<Track[]> {
		if (typeof (this.client as any)?.music?.getUpNext !== "function") {
			return [];
		}

		try {
			const upNext: any = await (this.client as any).music.getUpNext(videoId, true);
			const contents: any[] = Array.isArray(upNext?.contents) ? upNext.contents : [];
			const seenIds = new Set<string>();
			const tracks: Track[] = [];

			for (const item of contents) {
				const rawId = item?.video_id ?? item?.id ?? item?.endpoint?.payload?.videoId;
				const id = rawId ? String(rawId) : "";
				if (!id || seenIds.has(id)) continue;
				if (!options?.includeAnchor && id === videoId) continue;
				if (options?.excludedIds?.has(id)) continue;

				const track = this.buildTrack(item, requestedBy, { playlist: options?.listId });
				if (options?.excludedUrls?.has(track.url)) continue;

				seenIds.add(id);
				tracks.push(track);
			}

			const offset = options?.offset ?? 0;
			if (typeof options?.limit === "number") {
				return tracks.slice(offset, offset + options.limit);
			}
			return offset > 0 ? tracks.slice(offset) : tracks;
		} catch (error) {
			this.debug(`YTMUSIC getUpNext failed for ${videoId}:`, error);
			return [];
		}
	}

	// Parses "mm:ss" / "h:mm:ss" duration strings (e.g. YouTube's PlaylistVideo.duration.text) into seconds.
	// Returns NaN if the string cannot be parsed, so callers can keep falling back to other fields.
	private parseDurationTextToSeconds(text: unknown): number {
		if (typeof text !== "string" || !text.trim()) return NaN;
		const parts = text.trim().split(":");
		if (!parts.length || parts.some((p) => p === "" || Number.isNaN(Number(p)))) return NaN;
		return parts.reduce((acc, part) => acc * 60 + Number(part), 0);
	}

	private extractLockupOverlayDurationText(raw: any): string | undefined {
		const overlays = raw?.content_image?.overlays ?? raw?.content_image?.primary_thumbnail?.overlays;
		if (!Array.isArray(overlays)) return undefined;
		const durationPattern = /^\d{1,2}(:\d{2}){1,2}$/;
		for (const overlay of overlays) {
			const badges = overlay?.badges;
			if (!Array.isArray(badges)) continue;
			for (const badge of badges) {
				const text = typeof badge?.text === "string" ? badge.text.trim() : undefined;
				if (text && durationPattern.test(text)) return text;
			}
		}
		return undefined;
	}

	private isMusicVideoItem(raw: any): boolean {
		const musicType =
			raw?.endpoint?.payload?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType ??
			raw?.flex_columns?.[0]?.title?.endpoint?.payload?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig
				?.musicVideoType;
		return musicType === "MUSIC_VIDEO_TYPE_ATV" || musicType === "MUSIC_VIDEO_TYPE_OMV";
	}

	private async fetchYouTubeMusicItem(videoId: string): Promise<any | null> {
		if (!videoId || typeof (this.client as any)?.music?.getUpNext !== "function") {
			return null;
		}
		try {
			const queue: any = await (this.client as any).music.getUpNext(videoId, false);
			const contents = queue?.contents;
			if (!contents) return null;

			for (const node of contents) {
				const item = node as { type?: string; primary?: unknown };
				const candidate = (item?.type === "PlaylistPanelVideoWrapper" ? item.primary : item) as any;
				const candidateId = candidate?.video_id ?? candidate?.id ?? candidate?.endpoint?.payload?.videoId;
				if ((candidate?.type === "PlaylistPanelVideo" || candidateId) && String(candidateId) === videoId) {
					return this.isMusicVideoItem(candidate) ? candidate : null;
				}
			}
			return null;
		} catch (error) {
			this.debug(`YTMUSIC metadata lookup failed for ${videoId}:`, error);
			return null;
		}
	}

	private async searchYouTubeMusic(query: string, requestedBy: string): Promise<Track[]> {
		if (typeof (this.client as any)?.music?.search !== "function") {
			return [];
		}
		try {
			const cleanQuery = query.replace(/^(?:youtube|yt):/i, "").trim();
			const res: any = await (this.client as any).music.search(cleanQuery, { type: "song" });
			const items: any[] = res?.songs?.contents ?? res?.contents ?? [];
			const limit = this.options.searchLimit ?? 10;
			const tracks: Track[] = [];
			for (const item of items) {
				if (tracks.length >= limit) break;
				if (!item?.id && !item?.video_id) continue;
				tracks.push(this.buildTrack(item, requestedBy));
			}
			return tracks;
		} catch (error) {
			this.debug(`YTMUSIC search failed for "${query}":`, error);
			return [];
		}
	}

	// Build a Track from various YouTube object shapes (search item, playlist item, watch_next feed, basic_info, info)
	private buildTrack(raw: any, requestedBy: string, extra?: { playlist?: string }): Track {
		// NaN must be excluded here: youtubei.js's PlaylistVideo always sets `duration.seconds`
		// via `parseInt(data.lengthSeconds)`, which is NaN for playlist items (they don't carry
		// lengthSeconds) — without this filter, that NaN gets picked over the still-usable
		// `duration.text` string that follows it.
		const pickFirst = (...vals: any[]) =>
			vals.find((v) => v !== undefined && v !== null && v !== "" && !(typeof v === "number" && Number.isNaN(v)));

		// Try to resolve from multiple common shapes
		const id = pickFirst(
			raw?.id,
			raw?.video_id,
			raw?.videoId,
			raw?.content_id,
			raw?.identifier,
			raw?.basic_info?.id,
			raw?.basic_info?.video_id,
			raw?.basic_info?.videoId,
			raw?.basic_info?.content_id,
		);

		const title = pickFirst(
			raw?.metadata?.title?.text,
			raw?.title?.text,
			raw?.title,
			raw?.headline,
			raw?.basic_info?.title,
			"Unknown title",
		);

		const durationSeconds = Number(
			pickFirst(raw?.length_seconds, raw?.duration?.seconds, raw?.duration, raw?.basic_info?.duration),
		);
		const durationFromText = this.parseDurationTextToSeconds(
			pickFirst(raw?.duration?.text, raw?.length_text, this.extractLockupOverlayDurationText(raw)),
		);
		const duration = (Number.isFinite(durationSeconds) ? durationSeconds : durationFromText) * 1000;

		const thumb = pickFirst(
			raw?.thumbnails?.[0]?.url,
			raw?.thumbnail?.[0]?.url,
			raw?.thumbnail?.url,
			raw?.thumbnail?.thumbnails?.[0]?.url,
			raw?.thumbnail?.contents?.[0]?.url,
			raw?.content_image?.image?.[0]?.url,
			raw?.basic_info?.thumbnail?.[0]?.url,
			raw?.basic_info?.thumbnail?.[raw?.basic_info?.thumbnail?.length - 1]?.url,
			raw?.thumbnails?.[raw?.thumbnails?.length - 1]?.url,
		);

		const rawArtists: string[] =
			Array.isArray(raw?.artists) ?
				raw.artists
					.map((a: any) => (typeof a === "string" ? a.trim() : a?.name?.trim()))
					.filter((name: unknown): name is string => typeof name === "string" && name.length > 0)
			:	[];

		const channel = pickFirst(
			raw?.channel?.name,
			raw?.owner?.name,
			raw?.author?.name,
			typeof raw?.author === "string" ? raw.author : undefined,
			raw?.basic_info?.author,
		);

		const isMusic = Boolean(
			this.isMusicVideoItem(raw) ||
			raw?.type === "MusicResponsiveListItem" ||
			(raw?.type !== "PlaylistPanelVideo" && rawArtists.length > 0),
		);
		const author = isMusic && rawArtists.length > 0 ? rawArtists.join(", ") : channel;
		const musicMeta: YouTubeMusicMetadata | undefined =
			isMusic ?
				{
					title: String(title),
					artists: rawArtists,
					...(rawArtists.length > 0 ? { artist: rawArtists.join(", ") } : {}),
					...(channel ? { channel: String(channel) } : {}),
					source: "youtube_music",
				}
			:	undefined;

		const views = pickFirst(
			raw?.view_count,
			raw?.views,
			raw?.short_view_count,
			raw?.stats?.view_count,
			raw?.basic_info?.view_count,
		);

		const url = pickFirst(raw?.url, id ? `https://www.youtube.com/watch?v=${id}` : undefined);

		const isLive = Boolean(raw?.is_live ?? raw?.basic_info?.is_live ?? duration === 0);

		return {
			id: String(id),
			title: String(title),
			url: String(url),
			duration,
			thumbnail: thumb,
			requestedBy,
			source: this.name,
			isLive,
			metadata: {
				author,
				...(channel ? { channel: String(channel) } : {}),
				...(isMusic && rawArtists.length > 0 ? { artists: rawArtists } : {}),
				...(musicMeta ? { music: musicMeta } : {}),
				views,
				isLive,
				...(extra?.playlist ? { playlist: extra.playlist } : {}),
			},
		} as Track;
	}

	/**
	 * Determines if this plugin can handle the given query.
	 *
	 * @param query - The search query or URL to check
	 * @returns `true` if the plugin can handle the query, `false` otherwise
	 *
	 * @example
	 * plugin.canHandle("https://www.youtube.com/watch?v=dQw4w9WgXcQ"); // true
	 * plugin.canHandle("Never Gonna Give You Up"); // true
	 * plugin.canHandle("spotify:track:123"); // false
	 */
	canHandle(query: string): boolean {
		const q = (query || "").trim().toLowerCase();
		const isUrl = q.startsWith("http://") || q.startsWith("https://");
		if (isUrl) {
			return this.validate(query);
		}

		if (q.startsWith("youtube:") || q.startsWith("yt:")) return true;
		// Avoid intercepting explicit patterns for other extractors
		if (q.startsWith("tts:") || q.startsWith("say ")) return false;
		if (q.startsWith("spotify:") || q.includes("open.spotify.com")) return false;
		if (q.includes("soundcloud")) return false;

		// Treat remaining non-URL free text as YouTube-searchable
		return true;
	}

	/**
	 * Validates if a URL is a valid YouTube URL.
	 *
	 * @param url - The URL to validate
	 * @returns `true` if the URL is a valid YouTube URL, `false` otherwise
	 *
	 * @example
	 * plugin.validate("https://www.youtube.com/watch?v=dQw4w9WgXcQ"); // true
	 * plugin.validate("https://youtu.be/dQw4w9WgXcQ"); // true
	 * plugin.validate("https://spotify.com/track/123"); // false
	 */
	validate(url: string): boolean {
		try {
			const parsed = new URL(url);
			if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
			const allowedHosts = ["youtube.com", "www.youtube.com", "music.youtube.com", "youtu.be", "www.youtu.be", "m.youtube.com"];
			return allowedHosts.includes(parsed.hostname.toLowerCase());
		} catch (e) {
			return false;
		}
	}

	/**
	 * Searches for YouTube content based on the given query.
	 *
	 * This method handles both URL-based queries (direct video/playlist links) and
	 * text-based search queries. For URLs, it will extract video or playlist information.
	 * For text queries, it will perform a YouTube search and return up to 10 results.
	 *
	 * @param query - The search query (URL or text)
	 * @param requestedBy - The user ID who requested the search
	 * @returns A SearchResult containing tracks and optional playlist information
	 *
	 * @example
	 * // Search by URL
	 * const result = await plugin.search("https://www.youtube.com/watch?v=dQw4w9WgXcQ", "user123");
	 *
	 * // Search by text
	 * const searchResult = await plugin.search("Never Gonna Give You Up", "user123");
	 * console.log(searchResult.tracks); // Array of Track objects
	 */
	async search(query: string, requestedBy: string): Promise<SearchResult> {
		await this.ready;

		if (this.validate(query)) {
			const listId = this.extractListId(query);
			this.debug("List ID:", listId);

			if (listId) {
				if (this.isMixListId(listId)) {
					query = this.normalizeYouTubeMixUrl(query);
					const anchorVideoId = this.extractVideoId(query);
					if (anchorVideoId) {
						try {
							const musicMixTracks = await this.getMusicUpNextTracks(anchorVideoId, requestedBy, {
								listId,
								includeAnchor: true,
							});
							if (musicMixTracks.length > 0) {
								const anchorIndex = musicMixTracks.findIndex((t) => t.id === anchorVideoId);
								if (anchorIndex > 0) {
									const [anchorTrack] = musicMixTracks.splice(anchorIndex, 1);
									musicMixTracks.unshift(anchorTrack);
								} else if (anchorIndex === -1) {
									const anchorInfo: any = await this.client
										.getBasicInfo(anchorVideoId, { client: this.options.searchClientType || "WEB" })
										.catch(() => null);
									if (anchorInfo?.basic_info) {
										musicMixTracks.unshift(this.buildTrack(anchorInfo.basic_info, requestedBy));
									}
								}
								return {
									tracks: musicMixTracks,
									playlist: { name: "YouTube Mix", url: query, thumbnail: musicMixTracks[0]?.thumbnail },
								};
							}

							this.debug("Getting info for anchor video ID:", anchorVideoId);
							const info: any = await this.client.getInfo(anchorVideoId, { client: this.options.searchClientType || "WEB" });
							this.debug("Info:", info);
							const feed: any[] = info?.watch_next_feed || [];
							this.debug("Feed:", feed);
							const tracks: Track[] = await this.resolveFeedTracksWithMusicPriority(
								feed.filter((tr: any) => tr?.content_type === "VIDEO"),
								requestedBy,
								{ listId, excludedIds: new Set([anchorVideoId]) },
							);
							this.debug("Tracks:", tracks);
							const { basic_info } = info;

							const currTrack = this.buildTrack(basic_info, requestedBy);
							this.debug("Current track:", currTrack);
							tracks.unshift(currTrack);
							this.debug("Tracks:", tracks);
							return {
								tracks,
								playlist: { name: "YouTube Mix", url: query, thumbnail: tracks[0]?.thumbnail },
							};
						} catch {
							// ignore and fall back to normal playlist handling below
						}
					}
				}
				try {
					const playlist: any = await this.client.getPlaylist(listId);
					const videos: any[] = playlist?.videos || playlist?.items || [];
					const tracks: Track[] = videos.map((v: any) => this.buildTrack(v, requestedBy, { playlist: listId }));

					if (tracks.length > 0 || !this.extractVideoId(query)) {
						return {
							tracks,
							playlist: {
								name: playlist?.title || playlist?.metadata?.title || `Playlist ${listId}`,
								url: query,
								thumbnail: playlist?.thumbnails?.[0]?.url || playlist?.thumbnail?.url,
							},
						};
					}
				} catch {
					// fall back to single video search below
				}
				const fallbackUrl = new URL(query);
				fallbackUrl.searchParams.delete("list");
				return await this.search(fallbackUrl.toString(), requestedBy);
			}

			const videoId = this.extractVideoId(query);
			this.debug("Video ID:", videoId);

			if (videoId) {
				try {
					// Prioritize YouTube Music queue metadata first, then fall back to standard YouTube client
					const musicItem = await this.fetchYouTubeMusicItem(videoId);
					if (musicItem) {
						const track = this.buildTrack(musicItem, requestedBy);
						this.debug("Track created (music):", track);
						return { tracks: [track] };
					}

					const info: any =
						(await this.client.getBasicInfo(videoId, { client: this.options.searchClientType || "WEB" }).catch(() => null)) ||
						(await this.client.getInfo(videoId, { client: this.options.searchClientType || "WEB" }));
					this.debug("Video info:", info);

					if (info && (info.basic_info || info.video_details)) {
						const track = this.buildTrack(info.basic_info || info.video_details, requestedBy);
						this.debug("Track created:", track);
						return { tracks: [track] };
					}
				} catch (error) {
					this.debug("Failed to get video info:", error);
					// Fall through to search as backup
				}
			}

			// If we get here, either no videoId or getInfo failed - try search as fallback
			const res: any = await this.client.search(videoId || query, {
				type: "video" as any,
			});
			const items: any[] = res?.items || res?.videos || res?.results || [];
			const tracks: Track[] = items.slice(0, this.options.searchLimit ?? 10).map((v: any) => this.buildTrack(v, requestedBy));
			return { tracks };
		}

		// Rest of the method for non-URL queries...
		if (this.canHandle(query) === false) return { tracks: [] };

		// Prioritize YouTube Music song search first, then fall back to standard video search
		const musicTracks = await this.searchYouTubeMusic(query, requestedBy);
		if (musicTracks.length > 0) {
			return { tracks: musicTracks };
		}

		// Text search → return up to 10 video tracks
		const res: any = await this.client.search(query, {
			type: "video" as any,
		});
		const items: any[] = res?.items || res?.videos || res?.results || [];

		const tracks: Track[] = items.slice(0, this.options.searchLimit ?? 10).map((v: any) => this.buildTrack(v, requestedBy));

		return { tracks };
	}

	/**
	 * Extracts tracks from a YouTube playlist URL.
	 *
	 * @param url - The YouTube playlist URL
	 * @param requestedBy - The user ID who requested the extraction
	 * @returns An array of Track objects from the playlist
	 *
	 * @example
	 * const tracks = await plugin.extractPlaylist(
	 *   "https://www.youtube.com/playlist?list=PLrAXtmRdnEQy6nuLMOV8uM0bMq3MUfHc1",
	 *   "user123"
	 * );
	 * console.log(`Found ${tracks.length} tracks in playlist`);
	 */
	async extractPlaylist(url: string, requestedBy: string): Promise<Track[]> {
		await this.ready;

		const listId = this.extractListId(url);
		if (!listId) return [];

		try {
			// Attempt to handle dynamic Mix playlists via YTMUSIC upNext, falling back to watch_next feed
			if (this.isMixListId(listId)) {
				const anchorVideoId = this.extractVideoId(url);
				if (anchorVideoId) {
					try {
						const musicMixTracks = await this.getMusicUpNextTracks(anchorVideoId, requestedBy, {
							listId,
							includeAnchor: true,
						});
						if (musicMixTracks.length > 0) {
							return musicMixTracks;
						}

						const info: any = await this.client.getInfo(anchorVideoId, { client: this.options.searchClientType || "WEB" });
						const feed: any[] = info?.watch_next_feed || [];
						return await this.resolveFeedTracksWithMusicPriority(
							feed.filter((tr: any) => tr?.content_type === "VIDEO"),
							requestedBy,
							{ listId },
						);
					} catch {}
				}
			}

			const playlist: any = await (this.client as any).getPlaylist(listId);
			const videos: any[] = playlist?.videos || playlist?.items || [];
			return videos.map((v: any) => {
				return this.buildTrack(v, requestedBy, { playlist: listId }); //ack;
			});
		} catch {
			return [];
		}
	}

	/**
	 * Retrieves the audio stream for a YouTube track.
	 *
	 * The plugin first attempts youtubei.js with a BotGuard WebPO token,
	 * then falls back to SABR if the youtubei.js download fails.

	 *
	 * @param track - The Track object to get the stream for
	 * @returns A StreamInfo object containing the audio stream and metadata
	 * @throws {Error} If the track ID is invalid or stream extraction fails
	 *
	 * @example
	 * const track = { id: "dQw4w9WgXcQ", title: "Never Gonna Give You Up", ... };
	 * const streamInfo = await plugin.getStream(track);
	 * console.log(streamInfo.type); // "arbitrary"
	 * console.log(streamInfo.stream); // Readable stream
	 */
	async getStream(track: Track, signal?: AbortSignal): Promise<StreamInfo> {
		this.throwIfAborted(signal);

		if (!track.url && !track.id) {
			throw new Error("Track must have a URL or ID");
		}

		if (this.options?.fistStream && typeof this.options.fistStream === "function") {
			this.debug("🔁 Attempting user-provided fist stream method");
			let fbStream = null;
			try {
				fbStream = await this.options.fistStream(track);
			} catch (err: any) {
				fbStream = null;
				this.debug(`⚠️ User-provided fist stream failed: ${err?.message}`);
			}
			if (fbStream && fbStream?.stream) {
				this.debug("✅ User-provided fist stream successful");
				return fbStream;
			} else {
				this.debug("⚠️ User-provided fist stream failed or returned invalid stream");
			}
		}

		await this.ready;
		this.throwIfAborted(signal);

		const id = track.id || this.extractVideoId(track.url);
		if (!id) throw new Error("Invalid track id");

		const isLive = Boolean(track.isLive || track.duration === 0 || (track.metadata as any)?.isLive);
		const downloads =
			this.options?.preferYoutubei && !isLive ?
				[
					{
						name: "Direct format URL download with BotGuard",
						run: () => (this as any).downloadWithYoutubei?.(track, id, signal) ?? this.downloadWithDirectUrl(track, id, signal),
					},
					{ name: "SABR download", run: () => this.downloadWithSabr(track, id, signal) },
				]
			:	[
					{ name: "SABR download", run: () => this.downloadWithSabr(track, id, signal) },
					{
						name: "Direct format URL download with BotGuard",
						run: () => (this as any).downloadWithYoutubei?.(track, id, signal) ?? this.downloadWithDirectUrl(track, id, signal),
					},
				];
		const downloadFullStream = this.options?.downloadFullStream ?? true;
		let lastError: unknown;
		for (let index = 0; index < downloads.length; index++) {
			const download = downloads[index];
			try {
				this.debug(`🚀 Attempting ${download.name}`);
				const streamInfo = await download.run();
				if (downloadFullStream && !isLive && streamInfo?.stream && Readable.isReadable(streamInfo.stream)) {
					const expectedLength = Number((streamInfo.metadata as any)?.contentLength ?? 0) || undefined;
					this.debug(`⬇️ Buffering audio stream in background for ${id} (expected ${expectedLength ?? "unknown"} bytes)...`);
					streamInfo.stream = await this.createProgressiveBufferedStream(streamInfo.stream, id, signal, expectedLength);
					const originalRecreate = streamInfo.recreate;
					if (originalRecreate) {
						streamInfo.recreate = async (position: number, recreateSignal?: AbortSignal) => {
							const recreated = await originalRecreate(position, recreateSignal);
							if (!Readable.isReadable(recreated)) return recreated;
							return await this.createProgressiveBufferedStream(recreated, id, recreateSignal);
						};
					}
				}
				return streamInfo;
			} catch (error) {
				if (signal?.aborted) {
					throw signal.reason ?? new DOMException("The operation was aborted", "AbortError");
				}
				lastError = error;
				if (index < downloads.length - 1) {
					this.debug(`⚠️ ${download.name} failed, trying ${downloads[index + 1].name}:`, error);
				}
			}
		}

		if (this.options?.fallbackStream && typeof this.options.fallbackStream === "function") {
			this.debug("🔁 Attempting user-provided fallback stream method");
			try {
				const fbStream = await this.options.fallbackStream(track);
				if (fbStream?.stream) {
					this.debug("✅ User-provided fallback stream successful");
					return fbStream;
				}
			} catch (error) {
				this.debug("⚠️ User-provided fallback stream failed:", error);
			}
		}

		throw lastError;
	}

	private async createProgressiveBufferedStream(
		initialSource: Readable,
		id: string,
		signal?: AbortSignal,
		fallbackExpectedLength?: number,
	): Promise<Readable> {
		if (signal?.aborted) {
			if (!initialSource.destroyed) initialSource.destroy();
			throw signal.reason ?? new DOMException("The operation was aborted", "AbortError");
		}
		if (initialSource.errored) {
			throw initialSource.errored;
		}
		if (initialSource.destroyed && !initialSource.readableEnded) {
			throw new Error("Stream closed prematurely before download completed");
		}

		const hint = this.streamResumeHints?.get(initialSource);
		const expectedLength = hint?.expectedLength ?? fallbackExpectedLength;
		const resumeFrom = hint?.resumeFrom;
		const maxResumeRetries = 5;
		// Use a short stall timeout when Range-resume is supported, and 35s for SabrStream
		// so normal YouTube backoffTimeMs (~20-30s) completes while genuine stalls still
		// trigger recovery before the ~1 MB initial buffer (~65s) runs dry.
		const stallTimeoutMs = resumeFrom ? 20_000 : 35_000;
		const configuredInitialBytes = this.options?.initialBufferBytes;
		const initialBufferBytes =
			typeof configuredInitialBytes === "number" && Number.isFinite(configuredInitialBytes) && configuredInitialBytes > 0 ?
				Math.floor(configuredInitialBytes)
			:	3 * 1024 * 1024;
		const configuredBurstIdle = this.options?.burstIdleMs;
		const burstIdleMs =
			typeof configuredBurstIdle === "number" && Number.isFinite(configuredBurstIdle) && configuredBurstIdle >= 0 ?
				Math.floor(configuredBurstIdle)
			:	1500;

		const chunks: Buffer[] = [];
		let currentSource: Readable = initialSource;
		let chunkIndex = 0;
		let totalBytes = 0;
		let upstreamEnded = false;
		let upstreamError: Error | null = null;
		let outputDestroyed = false;
		let canPush = false;
		let initialSettled = false;
		let resumeAttempts = 0;
		let resuming = false;
		let stallTimer: NodeJS.Timeout | null = null;
		let burstTimer: NodeJS.Timeout | null = null;
		// Diagnostics: timing of upstream data so stalls/backoff can be told apart from consumer-side closes.
		const t0 = Date.now();
		let lastDataAt = t0;
		let dataEvents = 0;

		let resolveInitial!: (stream: Readable) => void;
		let rejectInitial!: (err: unknown) => void;
		const initialPromise = new Promise<Readable>((resolve, reject) => {
			resolveInitial = resolve;
			rejectInitial = reject;
		});

		const detachSource = (src: Readable) => {
			src.off("data", onData);
			src.off("end", onEnd);
			src.off("error", onError);
			src.off("close", onClose);
		};

		const clearStallTimer = () => {
			if (stallTimer) {
				clearTimeout(stallTimer);
				stallTimer = null;
			}
		};

		const resetStallTimer = () => {
			clearStallTimer();
			if (outputDestroyed || upstreamEnded || upstreamError || resuming) return;
			stallTimer = setTimeout(() => {
				if (!outputDestroyed && !upstreamEnded && !upstreamError && !resuming) {
					this.debug(`🐌 stall watchdog fired ${id} at ${totalBytes} bytes, idle=${Date.now() - lastDataAt}ms`);
					tryResumeOrFail(new Error(`Upstream download stalled after ${stallTimeoutMs}ms`));
				}
			}, stallTimeoutMs);
			stallTimer.unref?.();
		};

		const clearBurstTimer = () => {
			if (burstTimer) {
				clearTimeout(burstTimer);
				burstTimer = null;
			}
		};

		const cleanup = () => {
			clearStallTimer();
			clearBurstTimer();
			detachSource(currentSource);
			signal?.removeEventListener("abort", onAbort);
		};

		const logDebug = this.debug.bind(this);
		const output = new Readable({
			highWaterMark: 64 * 1024,
			read() {
				canPush = true;
				flushToOutput();
			},
			destroy(err, callback) {
				if (!upstreamEnded && initialSettled) {
					const now = Date.now();
					logDebug(
						`⏹️ Output stream destroyed early for ${id}: downloaded ${totalBytes}/${expectedLength ?? "?"} bytes, consumed ${chunkIndex}/${chunks.length} chunks, upstreamEnded=${upstreamEnded}, t=${now - t0}ms, idleSinceLastData=${now - lastDataAt}ms, err=${err?.message ?? "none"}, srcFlowing=${currentSource.readableFlowing}, srcDestroyed=${currentSource.destroyed}`,
					);
				}
				outputDestroyed = true;
				chunks.length = 0;
				cleanup();
				if (!currentSource.destroyed) {
					currentSource.destroy();
				}
				callback(err);
			},
		});

		const flushToOutput = () => {
			while (canPush && chunkIndex < chunks.length && !outputDestroyed) {
				const chunk = chunks[chunkIndex];
				// Release reference so GC can reclaim already-played chunks.
				(chunks as (Buffer | undefined)[])[chunkIndex] = undefined;
				chunkIndex++;
				canPush = output.push(chunk);
			}

			if (chunkIndex >= chunks.length && !outputDestroyed) {
				if (upstreamEnded) {
					output.push(null);
				} else if (upstreamError && !resuming) {
					output.destroy(upstreamError);
				}
			}
		};

		const finalizeFailure = (err: unknown) => {
			const errorObj = err instanceof Error ? err : new Error(String(err));
			upstreamError = errorObj;
			resuming = false;
			cleanup();
			if (!currentSource.destroyed) {
				currentSource.destroy();
			}
			if (!initialSettled) {
				initialSettled = true;
				outputDestroyed = true;
				chunks.length = 0;
				rejectInitial(err);
				return;
			}
			this.debug(`⚠️ Background audio download failed for ${id} at ${totalBytes} bytes:`, errorObj.message);
			if (!outputDestroyed) {
				output.destroy(errorObj);
			}
		};

		const tryResumeOrFail = (err: unknown) => {
			if (outputDestroyed || signal?.aborted || !resumeFrom || resumeAttempts >= maxResumeRetries) {
				finalizeFailure(err);
				return;
			}

			if (resuming) return;
			resuming = true;
			clearStallTimer();
			const attempt = ++resumeAttempts;
			const delayMs = 250 * attempt;
			detachSource(currentSource);
			if (!currentSource.destroyed) {
				currentSource.destroy();
			}

			this.debug(
				`⚠️ Background download interrupted for ${id} at ${totalBytes} bytes, resuming (${attempt}/${maxResumeRetries})...`,
			);

			setTimeout(() => {
				if (outputDestroyed || signal?.aborted) {
					finalizeFailure(signal?.reason ?? new DOMException("The operation was aborted", "AbortError"));
					return;
				}
				void resumeFrom(totalBytes, signal)
					.then((nextSource) => {
						if (outputDestroyed || signal?.aborted) {
							if (!nextSource.destroyed) nextSource.destroy();
							finalizeFailure(signal?.reason ?? new DOMException("The operation was aborted", "AbortError"));
							return;
						}
						resuming = false;
						attachSource(nextSource);
					})
					.catch((resumeErr) => {
						resuming = false;
						tryResumeOrFail(resumeErr);
					});
			}, delayMs);
		};

		const onData = (chunk: Buffer | Uint8Array | string) => {
			if (outputDestroyed) return;
			const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			if (buf.length === 0) return;
			resetStallTimer();
			const nowData = Date.now();
			dataEvents++;
			// Log every chunk for the first 20, then only gaps >= 2s or every ~1 MB.
			const gap = nowData - lastDataAt;
			if (dataEvents <= 20 || gap >= 2000 || Math.floor((totalBytes + buf.length) / 1048576) > Math.floor(totalBytes / 1048576)) {
				this.debug(`📦 ${id} +${buf.length}B total=${totalBytes + buf.length} gap=${gap}ms t=${nowData - t0}ms`);
			}
			lastDataAt = nowData;
			chunks.push(buf);
			totalBytes += buf.length;

			if (!initialSettled) {
				if (totalBytes >= initialBufferBytes) {
					initialSettled = true;
					clearBurstTimer();
					this.debug(
						`▶️ Initial buffer ready for ${id} (${totalBytes} bytes, ${chunks.length} chunks, t=${nowData - t0}ms), continuing download in background`,
					);
					resolveInitial(output);
				} else if (burstIdleMs > 0) {
					// SABR's fast burst can end before initialBufferBytes (then it waits on backoffTimeMs).
					// If upstream goes quiet, hand the stream to the player now and keep downloading in background.
					clearBurstTimer();
					burstTimer = setTimeout(() => {
						burstTimer = null;
						if (initialSettled || outputDestroyed || upstreamEnded || upstreamError) return;
						initialSettled = true;
						this.debug(
							`▶️ Fast burst ended for ${id} (upstream idle ${burstIdleMs}ms, ${totalBytes}/${initialBufferBytes} bytes, ${chunks.length} chunks, t=${Date.now() - t0}ms), returning stream, continuing download in background`,
						);
						resolveInitial(output);
						flushToOutput();
					}, burstIdleMs);
					burstTimer.unref?.();
				}
			}

			flushToOutput();
		};

		const onEnd = () => {
			this.debug(`🔚 upstream end ${id}: total=${totalBytes} expected=${expectedLength ?? "?"} t=${Date.now() - t0}ms`);
			if (expectedLength && expectedLength > 0 && totalBytes > 0 && totalBytes < expectedLength) {
				tryResumeOrFail(new Error(`Stream ended prematurely (${totalBytes}/${expectedLength} bytes)`));
				return;
			}
			upstreamEnded = true;
			cleanup();
			if (!initialSettled) {
				initialSettled = true;
				if (totalBytes === 0) {
					outputDestroyed = true;
					rejectInitial(new Error("Downloaded stream is empty"));
					return;
				}
				resolveInitial(output);
			}
			this.debug(`✅ Background audio download complete for ${id} (${totalBytes} bytes)`);
			flushToOutput();
		};

		const onError = (err: Error) => {
			this.debug(
				`❗ upstream error ${id} at ${totalBytes} bytes, t=${Date.now() - t0}ms, idle=${Date.now() - lastDataAt}ms: ${err?.message}`,
			);
			tryResumeOrFail(err);
		};

		const onClose = () => {
			this.debug(
				`🔒 upstream close ${id} at ${totalBytes} bytes, t=${Date.now() - t0}ms, ended=${upstreamEnded}, err=${upstreamError?.message ?? "none"}, resuming=${resuming}`,
			);
			if (!upstreamEnded && !upstreamError && !resuming) {
				tryResumeOrFail(new Error("Stream closed prematurely before download completed"));
			}
		};

		const onAbort = () => {
			const reason = signal?.reason ?? new DOMException("The operation was aborted", "AbortError");
			this.debug(
				`🛑 signal abort ${id} at ${totalBytes} bytes, t=${Date.now() - t0}ms, initialSettled=${initialSettled}`,
				reason,
			);
			finalizeFailure(reason);
		};

		const attachSource = (src: Readable) => {
			currentSource = src;
			src.on("data", onData);
			src.once("end", onEnd);
			src.once("error", onError);
			src.once("close", onClose);
			resetStallTimer();
		};

		attachSource(initialSource);
		signal?.addEventListener("abort", onAbort, { once: true });

		return await initialPromise;
	}

	/**
	 * Fetches a direct googlevideo URL in bounded HTTP Range chunks (2 MB) to avoid
	 * single-GET throttling (~30 KB/s) while respecting stream backpressure and aborts.
	 */
	private async createChunkedDirectStream(
		directUrl: string,
		initialPoToken: string,
		id: string,
		expectedLengthHint: number | undefined,
		highWaterMark: number,
		signal?: AbortSignal,
	): Promise<{ stream: Readable; totalLength?: number } | null> {
		const chunkBytes = 2 * 1024 * 1024;
		const separator = directUrl.includes("?") ? "&" : "?";
		let currentPoToken = initialPoToken;

		const buildUrl = (pot: string) => `${directUrl}${separator}pot=${encodeURIComponent(pot)}`;
		const firstRangeEnd =
			expectedLengthHint && expectedLengthHint > 0 ? Math.min(chunkBytes - 1, expectedLengthHint - 1) : chunkBytes - 1;

		const firstResponse = await fetch(buildUrl(currentPoToken), {
			signal,
			headers: {
				"User-Agent": "Mozilla/5.0",
				Accept: "*/*",
				Range: `bytes=0-${firstRangeEnd}`,
			},
		});

		if (!firstResponse.ok || !firstResponse.body) return null;

		if (firstResponse.status !== 206) {
			const nodeStream = await webStreamToNodeStream(firstResponse.body, highWaterMark, 0, signal);
			const totalLength = Number(firstResponse.headers.get("content-length") ?? expectedLengthHint ?? 0) || undefined;
			return { stream: nodeStream, totalLength };
		}

		const contentRange = firstResponse.headers.get("content-range");
		const totalMatch = contentRange?.match(/\/(\d+)$/);
		const totalLength = (totalMatch ? Number(totalMatch[1]) : 0) || expectedLengthHint || undefined;

		let closed = false;
		let activeController: AbortController | null = null;
		let resumeRead: (() => void) | null = null;

		const onAbort = () => {
			closed = true;
			activeController?.abort(signal?.reason);
			if (resumeRead) {
				const fn = resumeRead;
				resumeRead = null;
				fn();
			}
		};
		signal?.addEventListener("abort", onAbort, { once: true });

		const output = new Readable({
			highWaterMark,
			read() {
				if (resumeRead) {
					const fn = resumeRead;
					resumeRead = null;
					fn();
				}
			},
			destroy(err, callback) {
				closed = true;
				signal?.removeEventListener("abort", onAbort);
				activeController?.abort();
				if (resumeRead) {
					const fn = resumeRead;
					resumeRead = null;
					fn();
				}
				callback(err);
			},
		});

		const waitForDrain = () =>
			new Promise<void>((resolve) => {
				if (closed) {
					resolve();
					return;
				}
				resumeRead = resolve;
			});

		const pumpBody = async (body: ReadableStream<Uint8Array>): Promise<number> => {
			const reader = body.getReader();
			let bytesRead = 0;
			try {
				while (!closed) {
					const { done, value } = await reader.read();
					if (done) break;
					if (!value || value.length === 0) continue;
					bytesRead += value.length;
					if (!output.push(Buffer.from(value)) && !closed) {
						await waitForDrain();
					}
				}
			} finally {
				try {
					await reader.cancel();
				} catch {}
				try {
					reader.releaseLock();
				} catch {}
			}
			return bytesRead;
		};

		void (async () => {
			try {
				let offset = await pumpBody(firstResponse.body!);
				let tokenRefreshed = false;

				while (!closed && (totalLength === undefined || offset < totalLength)) {
					const end = totalLength !== undefined ? Math.min(offset + chunkBytes - 1, totalLength - 1) : offset + chunkBytes - 1;
					const controller = new AbortController();
					activeController = controller;
					const onOuterAbort = () => controller.abort(signal?.reason);
					signal?.addEventListener("abort", onOuterAbort, { once: true });

					let res: Response;
					try {
						res = await fetch(buildUrl(currentPoToken), {
							signal: controller.signal,
							headers: {
								"User-Agent": "Mozilla/5.0",
								Accept: "*/*",
								Range: `bytes=${offset}-${end}`,
							},
						});
					} finally {
						signal?.removeEventListener("abort", onOuterAbort);
						if (activeController === controller) activeController = null;
					}

					if (res.status === 403 && !tokenRefreshed && !closed) {
						tokenRefreshed = true;
						currentPoToken = await mintYouTubePoToken(id, signal);
						continue;
					}

					if (res.status === 416) {
						break;
					}

					if (!res.ok || !res.body) {
						throw new Error(`Failed to fetch direct range chunk (HTTP ${res.status})`);
					}

					tokenRefreshed = false;
					const chunkRead = await pumpBody(res.body);
					if (chunkRead === 0) break;
					offset += chunkRead;
					if (res.status !== 206) break;
				}

				if (!closed) {
					output.push(null);
				}
			} catch (err) {
				if (!closed && !output.destroyed) {
					output.destroy(err as Error);
				}
			} finally {
				signal?.removeEventListener("abort", onAbort);
			}
		})();

		return { stream: output, totalLength };
	}

	private async downloadWithDirectUrl(track: Track, id: string, signal?: AbortSignal): Promise<StreamInfo> {
		this.debug("🚀 Attempting direct format URL download with BotGuard WebPO token");
		this.throwIfAborted(signal);

		if (track.isLive || track.duration === 0 || (track.metadata as any)?.isLive) {
			throw new Error("Direct format download is not supported for live streams (requires SABR)");
		}

		const poToken = await mintYouTubePoToken(id, signal);
		this.throwIfAborted(signal);

		const clientsToTry = ["YTMUSIC", "IOS", "ANDROID"] as const;
		for (const clientType of clientsToTry) {
			try {
				this.throwIfAborted(signal);
				const videoInfo = await this.client.getBasicInfo(id, { client: clientType as any });
				if (videoInfo.basic_info?.is_live) {
					throw new Error("Direct format download is not supported for live streams (requires SABR)");
				}
				const format = videoInfo.chooseFormat({ quality: "best", type: "audio" });
				if (!format) continue;

				let directUrl: string | undefined = format.url;
				if (!directUrl && typeof format.decipher === "function") {
					try {
						directUrl = await format.decipher(this.client.session.player);
					} catch {}
				}

				if (!directUrl) continue;

				const expectedLengthHint = Number((format as any).content_length ?? (format as any).contentLength ?? 0) || undefined;
				const chunked = await this.createChunkedDirectStream(directUrl, poToken, id, expectedLengthHint, 64 * 1024, signal);
				if (!chunked || !Readable.isReadable(chunked.stream)) continue;

				const expectedLength = chunked.totalLength ?? expectedLengthHint;
				this.streamResumeHints?.set(chunked.stream, {
					expectedLength,
					resumeFrom: async (offsetBytes: number, resumeSignal?: AbortSignal) => {
						const nextPoToken = await mintYouTubePoToken(id, resumeSignal);
						const separator = directUrl.includes("?") ? "&" : "?";
						const resumeUrl = `${directUrl}${separator}pot=${encodeURIComponent(nextPoToken)}`;
						const resumeResponse = await fetch(resumeUrl, {
							signal: resumeSignal,
							headers: {
								"User-Agent": "Mozilla/5.0",
								Accept: "*/*",
								Range: `bytes=${offsetBytes}-`,
							},
						});
						if (!resumeResponse.ok || !resumeResponse.body) {
							throw new Error(`Failed to resume direct audio stream (HTTP ${resumeResponse.status})`);
						}
						const bytesToSkip = resumeResponse.status === 206 ? 0 : offsetBytes;
						return await webStreamToNodeStream(resumeResponse.body, 64 * 1024, bytesToSkip, resumeSignal);
					},
				});

				this.debug(`✅ Direct format audio download successful with client ${clientType}`);
				return {
					stream: chunked.stream,
					type: "arbitrary",
					position: 0,
					metadata: {
						...track.metadata,
						itag: format.itag,
						mime: (format as any).mime_type ?? (format as any).mimeType,
						contentLength: expectedLength,
					},
				};
			} catch (err) {
				this.debug(`Direct format download failed with client ${clientType}:`, err);
			}
		}

		throw new Error("Direct format URL download failed for all clients");
	}

	protected async downloadWithYoutubei(track: Track, id: string, signal?: AbortSignal): Promise<StreamInfo> {
		return this.downloadWithDirectUrl(track, id, signal);
	}

	private async downloadWithSabr(track: Track, id: string, signal?: AbortSignal): Promise<StreamInfo> {
		const { stream, format, title, author, duration } = await this.getSabrDL(track, id, signal);
		const isLive = Boolean(track.isLive || duration === 0 || track.duration === 0);

		return {
			stream,
			type: "arbitrary",
			position: 0,
			metadata: {
				...track.metadata,
				title,
				author,
				duration,
				itag: format.itag,
				mime: format.mimeType,
				contentLength: format.contentLength,
				isLive,
			},
			recreate: async (position: number, recreateSignal?: AbortSignal) => {
				const startTimeMs =
					typeof position === "number" && Number.isFinite(position) && position > 0 ? Math.floor(position) : undefined;
				this.debug(`🔁 Recreating SABR audio stream for ${id} at ${startTimeMs ?? 0}ms`);
				const recreateResult = await createSabrStream(
					id,
					this.client,
					{
						audioPreferences: {
							container: isLive ? ("mp4" as const) : undefined,
							preferredAudioCodec: isLive ? ("aac" as const) : ("opus" as const),
							...this.options?.audioPreferences,
						},
						enabledTrackTypes: EnabledTrackTypes.AUDIO_ONLY,
						startTimeMs,
					},
					recreateSignal,
				);
				return recreateResult.stream;
			},
		};
	}

	async getSabrDL(track: Track, id: string, signal?: AbortSignal) {
		this.throwIfAborted(signal);

		const expectedTitle = track.title.toLowerCase().trim();
		const expectedId = track.id || this.extractVideoId(track.url);

		if (expectedId && expectedId !== id) {
			this.debug(`⚠️ ID mismatch! Expected: ${expectedId}, Got: ${id}`);
		}

		this.debug("🚀 Attempting sabr download for video ID:", id);

		const isLive = Boolean(track.isLive || track.duration === 0 || (track.metadata as any)?.isLive);
		const sabrOptions = {
			audioPreferences: {
				container: isLive ? ("mp4" as const) : undefined,
				preferredAudioCodec: isLive ? ("aac" as const) : ("opus" as const),
				...this.options?.audioPreferences,
			},
			enabledTrackTypes: EnabledTrackTypes.AUDIO_ONLY,
		};

		const result = await createSabrStream(id, this.client, sabrOptions, signal);

		if (result.title && expectedTitle) {
			const actualTitle = result.title.toLowerCase().trim();
			const similarity = this.calculateTitleSimilarity(expectedTitle, actualTitle);
			this.debug(`Title similarity: ${similarity}% (Expected: "${expectedTitle}", Actual: "${result.title}")`);
		}

		this.debug("✅ Sabr download successful, stream ready");

		return result;
	}
	/**
	 * Gets related tracks for a given YouTube video.
	 *
	 * This method fetches the "watch next" feed from YouTube to find related videos
	 * that are similar to the provided track. It can filter out tracks that are
	 * already in the history to avoid duplicates.
	 *
	 * @param trackURL - The YouTube video URL to get related tracks for
	 * @param opts - Options for filtering and limiting results
	 * @param opts.limit - Maximum number of related tracks to return (default: 5)
	 * @param opts.offset - Number of tracks to skip from the beginning (default: 0)
	 * @param opts.history - Array of tracks to exclude from results
	 * @returns An array of related Track objects
	 *
	 * @example
	 * const related = await plugin.getRelatedTracks(
	 *   "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
	 *   { limit: 3, history: [currentTrack] }
	 * );
	 * console.log(`Found ${related.length} related tracks`);
	 */
	async getRelatedTracks(
		track: Track | String,
		opts: { limit?: number; offset?: number; history?: Track[] } = {},
	): Promise<Track[]> {
		await this.ready;
		const trackURL = typeof track === "string" ? track : (track as Track).url;
		const trackTitle = typeof track === "string" ? track : (track as Track).title;
		this.debug("Getting related tracks for:" + trackTitle);

		const videoId = this.extractVideoId(trackURL);
		this.debug("Video ID:", videoId);
		if (!videoId) {
			// If the last track URL is not a direct video URL (e.g., playlist URL),
			// we cannot fetch related videos reliably.
			return [];
		}
		const offset = opts?.offset ?? 0;
		const limit = opts?.limit ?? this.options.searchLimit ?? 10;

		const historyUrls = new Set((opts.history ?? []).map((t) => t.url));
		const excludedIds = new Set<string>([videoId]);
		for (const h of opts.history ?? []) {
			if (h?.id) excludedIds.add(String(h.id));
			const hId = h?.url ? this.extractVideoId(h.url) : null;
			if (hId) excludedIds.add(hId);
		}

		const musicRelated = await this.getMusicUpNextTracks(videoId, "auto", {
			includeAnchor: false,
			excludedIds,
			excludedUrls: historyUrls,
			offset,
			limit,
		});
		if (musicRelated.length > 0) {
			return musicRelated;
		}

		this.debug("Getting info for video ID:", videoId);
		const info: any = await this.client.getInfo(videoId, { client: this.options.searchClientType || "WEB" });
		const related: any[] = info?.watch_next_feed || [];
		this.debug("Found related videos:", related.length);

		const relatedfilter = related.filter((tr: any) => tr?.content_type === "VIDEO" && !historyUrls.has(tr?.url));
		const prioritized = await this.resolveFeedTracksWithMusicPriority(relatedfilter, "auto", {
			fallbackToLightweight: false,
			excludedIds,
		});

		return prioritized.slice(offset, offset + limit);
	}

	/**
	 * Provides a fallback stream by searching for the track title.
	 *
	 * This method is used when the primary stream extraction fails. It performs
	 * a search using the track's title and attempts to get a stream from the
	 * first search result.
	 *
	 * @param track - The Track object to get a fallback stream for
	 * @returns A StreamInfo object containing the fallback audio stream
	 * @throws {Error} If no fallback track is found or stream extraction fails
	 *
	 * @example
	 * try {
	 *   const stream = await plugin.getStream(track);
	 * } catch (error) {
	 *   // Try fallback
	 *   const fallbackStream = await plugin.getFallback(track);
	 * }
	 */
	async getFallback(track: Track): Promise<StreamInfo> {
		try {
			const result = await this.search(track.title, "youtube-fallback");
			const first = result.tracks[0];
			if (!first) throw new Error("No fallback track found");
			this.debug("Fallback track:", first.title, "URL:", first.url);
			return await this.getStream(first);
		} catch (e: any) {
			throw new Error(`YouTube fallback search failed: ${e?.message || e}`);
		}
	}

	async getVideo(track: Track, signal?: AbortSignal): Promise<StreamInfo> {
		if (!track?.url && !track?.id && !track?.title) throw new Error("Track must have a URL, ID, or title");
		this.throwIfAborted(signal);
		await this.ready;
		this.throwIfAborted(signal);

		let id = track.id || this.extractVideoId(track.url);
		if (!id && track.title) {
			const query = `${track.title} ${track.author || track.metadata?.author || ""}`.trim();
			this.debug("🎬 No direct YouTube ID for track, searching video:", query);
			try {
				const searchRes = await this.search(query, "youtube-video");
				const first = searchRes.tracks?.[0];
				if (first) {
					id = first.id || this.extractVideoId(first.url);
				}
			} catch (err) {
				this.debug("⚠️ Video fallback search failed:", err);
			}
		}
		if (!id) throw new Error("Invalid YouTube video id");

		const isLive = Boolean(track.isLive || track.duration === 0 || (track.metadata as any)?.isLive);
		const downloads = [
			{
				name: "SABR video download",
				run: async () => {
					this.debug("🎬 Resolving YouTube video through SABR:", id);
					const videoOptions = {
						videoPreferences: {
							quality: isLive ? "720p" : "1080p",
							preferredVideoCodec: (isLive ? "vp9" : "h264") as any,
							...this.options?.videoPreferences,
						},
						audioPreferences: {
							container: isLive ? ("mp4" as const) : undefined,
							preferredAudioCodec: isLive ? ("aac" as const) : ("opus" as const),
							...this.options?.audioPreferences,
						},
					};

					const result = await createSabrVideoStream(id, this.client, videoOptions as any, signal);
					this.throwIfAborted(signal);
					this.debug("✅ YouTube SABR video stream ready:", result.format);

					return {
						stream: result.stream,
						type: "arbitrary",
						position: 0,
						metadata: {
							...track.metadata,
							title: result.title,
							author: result.author,
							duration: result.duration,
							itag: result.format.itag,
							mime: result.format.mimeType,
							contentLength: result.format.contentLength,
							mediaType: "video",
							isLive,
						},
						destroy: (result as any).destroy,
						recreate: async (position: number, recreateSignal?: AbortSignal) => {
							const startTimeMs =
								typeof position === "number" && Number.isFinite(position) && position > 0 ? Math.floor(position) : undefined;
							const res = await createSabrVideoStream(
								id,
								this.client,
								{
									videoPreferences: {
										quality: isLive ? "720p" : "1080p",
										preferredVideoCodec: (isLive ? "vp9" : "h264") as any,
										...this.options?.videoPreferences,
									},
									audioPreferences: {
										container: isLive ? ("mp4" as const) : undefined,
										preferredAudioCodec: isLive ? ("aac" as const) : ("opus" as const),
										...this.options?.audioPreferences,
									},
									startTimeMs,
								} as any,
								recreateSignal,
							);
							return res.stream;
						},
					} as StreamInfo;
				},
			},
			{
				name: "Direct video URL download with BotGuard",
				run: () => this.downloadVideoWithDirectUrl(track, id, signal),
			},
		];

		let lastError: unknown;
		for (let i = 0; i < downloads.length; i++) {
			const dl = downloads[i];
			try {
				this.debug(`🎬 Attempting ${dl.name}`);
				return await dl.run();
			} catch (err) {
				if (signal?.aborted) throw signal.reason ?? new DOMException("The operation was aborted", "AbortError");
				lastError = err;
				this.debug(`⚠️ ${dl.name} failed:`, err);
			}
		}

		throw lastError;
	}

	private async downloadVideoWithDirectUrl(track: Track, id: string, signal?: AbortSignal): Promise<StreamInfo> {
		this.debug("🎬 Attempting direct video format URL download with BotGuard WebPO token");
		this.throwIfAborted(signal);

		if (track.isLive || track.duration === 0 || (track.metadata as any)?.isLive) {
			throw new Error("Direct video format download is not supported for live streams (requires SABR)");
		}

		const poToken = await mintYouTubePoToken(id, signal);
		this.throwIfAborted(signal);

		const clientsToTry = ["IOS", "WEB", "TVHTML5"] as const;
		for (const clientType of clientsToTry) {
			try {
				this.throwIfAborted(signal);
				const videoInfo = await this.client.getBasicInfo(id, { client: clientType as any });
				if (videoInfo.basic_info?.is_live) {
					throw new Error("Direct video format download is not supported for live streams (requires SABR)");
				}
				const format = videoInfo.chooseFormat({
					quality: "best",
					type: "video",
					format: "mp4",
				});
				if (!format) continue;

				let directUrl: string | undefined = format.url;
				if (!directUrl && typeof format.decipher === "function") {
					try {
						directUrl = await format.decipher(this.client.session.player);
					} catch {}
				}

				if (!directUrl) continue;

				const expectedLengthHint = Number((format as any).content_length ?? (format as any).contentLength ?? 0) || undefined;
				const chunked = await this.createChunkedDirectStream(directUrl, poToken, id, expectedLengthHint, 256 * 1024, signal);
				if (!chunked || !Readable.isReadable(chunked.stream)) continue;
				const nodeStream = chunked.stream;

				return {
					stream: nodeStream,
					type: "arbitrary",
					position: 0,
					metadata: {
						...track.metadata,
						itag: format.itag,
						mime: (format as any).mime_type ?? (format as any).mimeType,
						contentLength: chunked.totalLength ?? expectedLengthHint,
						mediaType: "video",
					},
					destroy: () => {
						if (!nodeStream.destroyed && typeof nodeStream.destroy === "function") {
							try {
								nodeStream.destroy();
							} catch {}
						}
					},
					recreate: async (position: number, recreateSignal?: AbortSignal) => {
						const startTimeMs =
							typeof position === "number" && Number.isFinite(position) && position > 0 ? Math.floor(position) : undefined;

						const res = await createSabrVideoStream(
							id,
							this.client,
							{
								videoPreferences: {
									quality: "1080p",
									preferredVideoCodec: "h264" as const,
									...this.options?.videoPreferences,
								},
								audioPreferences: {
									preferredAudioCodec: "opus" as const,
									...this.options?.audioPreferences,
								},
								startTimeMs,
							} as any,
							recreateSignal,
						);
						return res.stream;
					},
				};
			} catch (err) {
				this.debug(`Direct video download with client ${clientType} failed:`, err);
			}
		}

		throw new Error("Direct video format URL download failed for all available clients");
	}

	private normalizeYouTubeMixUrl(input: string): string {
		try {
			const u = new URL(input);

			if (!["youtube.com", "www.youtube.com", "music.youtube.com", "m.youtube.com"].includes(u.hostname.toLowerCase())) {
				return input;
			}

			const listId = u.searchParams.get("list");

			if (!listId || !this.isMixListId(listId)) {
				return input;
			}

			// Already has a video ID
			const videoId = u.searchParams.get("v");
			if (videoId) {
				return input;
			}

			// playlist?list=RD<videoId>
			const mixVideoId = listId.slice(2);

			if (!/^[\w-]{11}$/.test(mixVideoId)) {
				return input;
			}

			const normalized = new URL("https://www.youtube.com/watch");

			normalized.searchParams.set("v", mixVideoId);
			normalized.searchParams.set("list", listId);
			normalized.searchParams.set("index", "1");

			return normalized.toString();
		} catch {
			return input;
		}
	}

	private extractVideoId(input: string): string | null {
		try {
			const u = new URL(input);
			const host = u.hostname.toLowerCase();
			const allowedShortHosts = ["youtu.be", "www.youtu.be"];
			const allowedLongHosts = ["youtube.com", "www.youtube.com", "music.youtube.com", "m.youtube.com"];
			if (allowedShortHosts.includes(host)) {
				return u.pathname.split("/").filter(Boolean)[0] || null;
			}
			if (allowedLongHosts.includes(host)) {
				// watch?v=, shorts/, embed/, live/
				const v = u.searchParams.get("v");
				if (v) return v;
				const segments = u.pathname.split("/").filter(Boolean);
				if (segments.length >= 2 && ["shorts", "embed", "live", "v"].includes(segments[0])) {
					return segments[1] || null;
				}
			}
			return null;
		} catch {
			return null;
		}
	}

	private isMixListId(listId: string): boolean {
		// YouTube dynamic mixes typically start with 'RD'
		return typeof listId === "string" && listId.toUpperCase().startsWith("RD");
	}

	private extractListId(input: string): string | null {
		try {
			const u = new URL(input);
			return u.searchParams.get("list");
		} catch {
			return null;
		}
	}
	private calculateTitleSimilarity(title1: string, title2: string): number {
		const normalize = (str: string) =>
			str
				.toLowerCase()
				.replace(/[\(\[].*?[\)\]]/g, "")
				.replace(/[^\w\s]/g, "")
				.replace(/\s+/g, " ")
				.trim();

		const norm1 = normalize(title1);
		const norm2 = normalize(title2);

		if (norm1 === norm2) return 100;
		if (norm1.includes(norm2) || norm2.includes(norm1)) return 85;

		// Word overlap
		const words1 = new Set(norm1.split(" "));
		const words2 = new Set(norm2.split(" "));
		const intersection = new Set([...words1].filter((x) => words2.has(x)));
		const union = new Set([...words1, ...words2]);

		return (intersection.size / union.size) * 100;
	}
}
