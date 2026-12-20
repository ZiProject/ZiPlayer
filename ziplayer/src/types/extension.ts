import type { VoiceConnection } from "@discordjs/voice";
import type { Player } from "../player/Player";
import type { PlayerManager } from "../player/PlayerManager";
import type { Track, SearchResult, StreamInfo } from ".";

/**
 * Extension interface
 *
 * @example
 * const extension: SourceExtension = {
 *   name: "YouTube",
 *   version: "1.0.0"
 * };
 */
export interface SourceExtension {
	name: string;
	version: string;
	connection?: VoiceConnection;
	player: Player | null;
	active(busOrContext: any, manager?: PlayerManager): boolean | Promise<boolean>;
	attach?(playerId: string, player: Player): void | Promise<void>;
	detach?(playerId: string): void | Promise<void>;
	dispose?(): void | Promise<void>;
	onRegister?(context: ExtensionContext): void | Promise<void>;
	onDestroy?(context: ExtensionContext): void | Promise<void>;
	beforePlay?(
		context: ExtensionContext,
		payload: ExtensionPlayRequest,
	): Promise<ExtensionPlayResponse | void> | ExtensionPlayResponse | void;
	afterPlay?(context: ExtensionContext, payload: ExtensionAfterPlayPayload): Promise<void> | void;
	provideSearch?(
		context: ExtensionContext,
		payload: ExtensionSearchRequest,
	): Promise<SearchResult | null | undefined> | SearchResult | null | undefined;
	provideStream?(
		context: ExtensionContext,
		payload: ExtensionStreamRequest,
	): Promise<StreamInfo | null | undefined> | StreamInfo | null | undefined;
}

export type ExtensionMethod = "beforePlay" | "afterPlay" | "provideSearch" | "provideStream";

import type { Bus } from "../bus";
import type { TrackRequester } from "./ziplayer";

/**
 * Context for the extension
 */
export interface ExtensionContext {
	playerId: string;
	bus: Bus;
	signal?: AbortSignal;
	track?: Track;
	query?: string;
	requestedBy?: any;
	/** @deprecated Use bus or playerId */
	player?: Player | null;
	/** @deprecated Use bus or playerId */
	manager?: PlayerManager | null;
	playNext?: () => Promise<void>;
	skip?: () => void;
	emit?: (event: string, ...args: any[]) => void;
}

/**
 * Request for the extension to play a track
 *
 * @example
 * const request: ExtensionPlayRequest = {
 *   query: "Song Name",
 *   requestedBy: "user123"
 * };
 */
export interface ExtensionPlayRequest {
	query: string | Track;
	requestedBy?: TrackRequester;
}

/**
 * Response for the extension to play a track
 *
 * @example
 * const response: ExtensionPlayResponse = {
 *   handled: true,
 *   query: "Song Name",
 *   requestedBy: "user123"
 * };
 */
export interface ExtensionPlayResponse {
	handled?: boolean;
	query?: string | Track;
	requestedBy?: TrackRequester;
	tracks?: Track[];
	isPlaylist?: boolean;
	success?: boolean;
	error?: Error;
}

/**
 * Payload for the extension to play a track
 *
 * @example
 * const payload: ExtensionAfterPlayPayload = {
 *   success: true,
 *   query: "Song Name",
 *   requestedBy: "user123"
 * };
 */
export interface ExtensionAfterPlayPayload {
	success: boolean;
	query: string | Track;
	requestedBy?: TrackRequester;
	tracks?: Track[];
	isPlaylist?: boolean;
	error?: Error;
}

/**
 * Request for the extension to stream a track
 *
 * @example
 * const request: ExtensionStreamRequest = {
 *   track: track
 * };
 */
export interface ExtensionStreamRequest {
	track: Track;
}

/**
 * Request for the extension to search for a track
 *
 * @example
 * const request: ExtensionSearchRequest = {
 *   query: "Song Name",
 *   requestedBy: "user123"
 * };
 */
export interface ExtensionSearchRequest {
	query: string;
	requestedBy: string;
	signal?: AbortSignal;
}
