import type { Player, Requester, SearchResult, Track } from "ziplayer";
import type { InternalNode, LavalinkPlaylistData, LavalinkRawTrack } from "../types/lavalink";
import { getEncoded, isUrl } from "./helpers";

export class TrackResolver {
	private debug: (message: string, ...optional: any[]) => void;

	constructor(debug: boolean) {
		this.debug = (message: string, ...optional: any[]) => {
			if (!debug) return;
			const formatted = `[TrackResolver] ${message}`;
			console.log(formatted, ...optional);
		};
	}

	mapToTrack(raw: LavalinkRawTrack, requestedBy: Requester, nodeIdentifier?: string | null): Track {
		const track: Track = {
			id: raw.info.identifier,
			title: raw.info.title,
			url: raw.info.uri ?? raw.info.identifier,
			duration: raw.info.length ?? 0,
			thumbnail: raw.info.artworkUrl ?? undefined,
			requestedBy,
			source: raw.info.sourceName ?? "lavalink",
			metadata: {
				lavalink: {
					encoded: raw.encoded,
					info: raw.info,
					pluginInfo: raw.pluginInfo ?? {},
					node: nodeIdentifier ?? null,
				},
			},
		};
		return track;
	}

	resolveTrackFromLavalink(player: Player, raw: LavalinkRawTrack): Track | null {
		if (!raw) return null;
		const current = player.queue.currentTrack;
		if (current && getEncoded(current) === raw.encoded) return current;
		const upcoming = player.queue.tracks;
		for (const track of [current, ...upcoming]) {
			if (track && getEncoded(track) === raw.encoded) return track;
		}
		return {
			id: raw.info.identifier,
			title: raw.info.title,
			url: raw.info.uri ?? raw.info.identifier,
			duration: raw.info.length ?? 0,
			thumbnail: raw.info.artworkUrl ?? undefined,
			requestedBy: current?.requestedBy ?? { id: "Unknown", username: "Unknown" },
			source: raw.info.sourceName ?? "lavalink",
			metadata: {
				...(current?.metadata ?? {}),
				lavalink: {
					encoded: raw.encoded,
					info: raw.info,
					pluginInfo: raw.pluginInfo,
					node: current?.metadata?.lavalink?.node ?? null,
				},
			},
		};
	}

	private getCandidateNodes(nodeManager: any): InternalNode[] {
		const primary = nodeManager.selectNode() as InternalNode | null;
		const all = (typeof nodeManager.getAllNodes === "function" ? nodeManager.getAllNodes() : []) as InternalNode[];
		const connected = all.filter((n) => n.connected && n.wsConnected && n.sessionId);
		if (!primary) return connected;
		return [primary, ...connected.filter((n) => n !== primary)];
	}

	private async loadTracksWithFallback(nodeManager: any, identifier: string): Promise<{ node: InternalNode; response: any }> {
		const candidates = this.getCandidateNodes(nodeManager);
		if (candidates.length === 0) throw new Error("No Lavalink nodes connected");

		let lastError: Error | null = null;
		for (const node of candidates) {
			try {
				const response = await nodeManager.loadTracks(node, identifier);
				if (!response) {
					lastError = new Error("Invalid response from Lavalink");
					continue;
				}
				if (response.loadType === "error") {
					const data = response.data as { message?: string; severity?: string } | null;
					lastError = new Error(data?.message ?? "Lavalink error");
					continue;
				}
				return { node, response };
			} catch (err) {
				lastError = err instanceof Error ? err : new Error(String(err));
			}
		}
		throw lastError ?? new Error("All Lavalink nodes failed to load tracks");
	}

	async ensureTrackEncoded(player: any, track: Track, requestedBy: Requester, nodeManager: any): Promise<void> {
		if (getEncoded(track)) return;

		const identifier = track.url && isUrl(track.url) ? track.url : track.id || track.title;
		if (!identifier) throw new Error("Cannot resolve track identifier for Lavalink");

		this.debug(`Ensuring track encoded with identifier: ${identifier} (isUrl: ${isUrl(identifier)})`);

		const { node, response } = await this.loadTracksWithFallback(nodeManager, identifier);

		if (response.loadType === "empty") {
			throw new Error("Track not found on Lavalink");
		}

		let raw: LavalinkRawTrack | null = null;

		if (response.loadType === "track") {
			raw = response.data as LavalinkRawTrack;
		} else if (response.loadType === "search" || response.loadType === "playlist") {
			const tracks =
				Array.isArray(response.data) ?
					(response.data as LavalinkRawTrack[])
				:	((response.data as LavalinkPlaylistData)?.tracks ?? []);
			raw = tracks[0];
		}

		if (!raw) throw new Error("Track not found on Lavalink");

		const mapped = this.mapToTrack(raw, requestedBy, node.identifier);
		track.metadata = mapped.metadata;
	}

	async searchLavalink(
		query: string,
		requestedBy: Requester,
		nodeManager: any,
		searchPrefix: string = "ytsearch",
	): Promise<SearchResult> {
		const hasPrefix = /^[a-z]{2,10}search:/i.test(query);
		const identifier = isUrl(query) || hasPrefix ? query : `${searchPrefix}:${query}`;
		this.debug(`Searching with identifier: ${identifier} (isUrl: ${isUrl(query)})`);

		const { node, response } = await this.loadTracksWithFallback(nodeManager, identifier);

		switch (response.loadType) {
			case "error": {
				const data = response.data as { message?: string; severity?: string } | null;
				throw new Error(data?.message ?? "Lavalink error");
			}
			case "empty":
				throw new Error("No tracks found");
			case "playlist": {
				const playlist = response.data as LavalinkPlaylistData;
				const tracks = playlist.tracks.map((raw) => this.mapToTrack(raw, requestedBy, node.identifier));
				return {
					tracks,
					playlist: {
						name: playlist.info?.name ?? "Playlist",
						url: playlist.info?.url ?? identifier,
						thumbnail: playlist.info?.artworkUrl ?? undefined,
					},
				};
			}
			case "track": {
				const raw = response.data as LavalinkRawTrack;
				if (!raw) throw new Error("No track data received");
				return { tracks: [this.mapToTrack(raw, requestedBy, node.identifier)] };
			}
			case "search":
			default: {
				const list = Array.isArray(response.data) ? (response.data as LavalinkRawTrack[]) : [];
				const tracks = list.map((raw) => this.mapToTrack(raw, requestedBy, node.identifier));
				return { tracks };
			}
		}
	}
}
