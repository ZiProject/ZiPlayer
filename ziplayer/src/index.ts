import { PlayerManager, getGlobalManager } from "./player/PlayerManager";

export { Player, assertVoiceChannel } from "./player/Player";
export type { PlayerHost, PlayerWebAudioRegistration } from "./player/Player";
export { PlayerManager, getGlobalManager } from "./player/PlayerManager";
export type { ExtendedPlayerManagerOptions } from "./player/PlayerManager";
export { attachEventBridge } from "./player/EventBridge";
export type { EventBridgeHost } from "./player/EventBridge";

export { Bus, BusOwner, BusExecError, isBusExecError } from "./bus";
export type {
	BusErrorCode,
	BusExecErrorInit,
	BusOptions as EventBusOptions,
	BusSource,
	ExecMode,
	Stage,
	LanePolicy,
	LaneSpec,
	LogLevel,
	LogFn,
	RegOptions,
	ExecOptions,
	NameDefaults,
	TryResult,
	ExecContext,
	Handler,
	EventMeta,
	Listener,
	ListenOptions,
	TraceKind,
	TraceStatus,
	TraceRecord,
	TraceFilter,
	HandlerInfo,
	InspectResult,
} from "./bus";

export {
	flow,
	exec,
	code,
	emit,
	FlowBuilder,
	BranchBuilder,
	validateFlow,
	FlowPatcher,
	FlowRegistry,
	DEFAULT_FLOWS,
	registerDefaultFlows,
	connConnectFlow,
	playerDestroyFlow,
	playNextFlow,
	playRelatedFlow,
	playRequestFlow,
	playStartFlow,
	streamRepositionFlow,
	trackEndFlow,
} from "./flows";
export type * from "./flows";

export {
	createControllers,
	AudioController,
	ConnectionController,
	FadeController,
	FlowController,
	ForwardController,
	PlayController,
	PluginController,
	PreloadController,
	PresenceController,
	QueueController,
	RecoveryController,
	ResolveController,
	SaveController,
	StreamController,
	TTSController,
	isSafeCustomFilter,
} from "./controllers";
export type { ControllerSet, PlayerHandle, PlayFlowState, QueueLoopMode } from "./controllers";

export {
	WebAudioConnection,
	encodeWebAudioOpusFrame,
	decodeWebAudioOpusFrame,
	WEB_AUDIO_MAGIC_0,
	WEB_AUDIO_MAGIC_1,
	WEB_AUDIO_PROTOCOL_VERSION_V1,
	WEB_AUDIO_FLAG_CODEC_OPUS,
	WEB_AUDIO_OPUS_SAMPLE_RATE_HZ,
	WEB_AUDIO_OPUS_CHANNELS,
	WEB_AUDIO_OPUS_CODEC_ID,
	WEB_AUDIO_MAX_MESSAGE_BYTES,
	DEFAULT_MAX_BUFFERED_BYTES,
	DEFAULT_MAX_QUEUED_PACKETS,
} from "./output/WebAudioConnection";
export type {
	WebAudioConnectionOptions,
	WebAudioConnectionStats,
	WebAudioConnectionState,
	WebSocketLike,
} from "./output/WebAudioConnection";

export {
	createOpusAudioResource,
	demuxOggOpusToPackets,
	demuxWebmOpusToPackets,
	getOpusPacketDurationMs,
	validateOpusPacketDuration,
	validateOpusPacketFraming,
} from "./audio/OpusSourceAdapter";
export type { CreateOpusAudioResourceOptions } from "./audio/OpusSourceAdapter";
export { StreamManager } from "./structures/StreamManager";
export { PlayerQueue } from "./structures/PlayerQueue";
export { PlayerFilter } from "./structures/PlayerFilter";
export { PcmCrossfadeMixer } from "./audio/PcmCrossfadeMixer";
export type {
	CrossfadeCurve,
	CrossfadeOptions,
	PcmMixerOptions,
	PlaySlotOptions,
	SlotEndReason,
	SlotEvent,
} from "./audio/PcmCrossfadeMixer";
export { resolveFfmpegExecutable } from "./audio/ffmpegLimits";
export {
	isBlockedIpAddress,
	parseMediaUrl,
	resolvePublicAddresses,
	assertSafeMediaUrl,
	openSafeHttpStream,
	UnsafeMediaUrlError,
} from "./audio/urlSafety";

export * from "./types";
export * from "./plugins";
export * from "./extensions";

export default PlayerManager;
export const getManager = () => getGlobalManager();
export const getPlayer = (guildOrId: string) => getManager()?.get(guildOrId);
