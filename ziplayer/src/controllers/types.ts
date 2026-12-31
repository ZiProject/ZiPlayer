import type { AudioPlayer, AudioResource } from "@discordjs/voice";
import type { LoopMode, PlayOptions, PlayerOptions, StreamInfo, Track, TrackMiddleware, Requester } from "../types";

export interface PlayerHandle {
	readonly id: string;
	readonly options: PlayerOptions;
	readonly hasFilters: boolean;
	readonly volume: number;
	readonly isPaused: boolean;
	readonly isPlaying: boolean;
	readonly audioPlayer?: AudioPlayer;
	readonly trackMiddleware?: TrackMiddleware[] | TrackMiddleware ;
}

export interface PlayFlowState {
	playerId: string;
	player?: PlayerHandle;
	query?: string | Track | Track[];
	requestedBy?: Requester;
	options?: PlayOptions;
	track?: Track | null;
	tracks?: Track[];
	playlist?: { name: string; url?: string; thumbnail?: string } | null;
	stream?: StreamInfo | null;
	resource?: AudioResource | null;
	related?: Track[];
	next?: Track | null;
	position?: number;
	reason?: "seek" | "stuck" | "filter" | "end" | "skip" | "stop" | "destroy" | string;
	alreadyPlaying?: boolean;
	sessionId?: number;
	fromTrack?: Track | null;
	fadeMs?: number;
	kind?: "discord" | "webaudio" | string;
	channel?: any;
	connection?: any;
	connectionId?: string;
	[key: string]: any;
}

export type QueueLoopMode = LoopMode;
