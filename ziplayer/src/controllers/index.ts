import type { Bus } from "../bus";
import { AudioController } from "./AudioController";
import { ConnectionController } from "./ConnectionController";
import { FadeController } from "./FadeController";
import { FlowController } from "./FlowController";
import { ForwardController } from "./ForwardController";
import { PlayController } from "./PlayController";
import { PluginController } from "./PluginController";
import { PreloadController } from "./PreloadController";
import { PresenceController } from "./PresenceController";
import { QueueController } from "./QueueController";
import { RecoveryController } from "./RecoveryController";
import { ResolveController } from "./ResolveController";
import { SaveController } from "./SaveController";
import { StreamController } from "./StreamController";
import { TTSController } from "./TTSController";

export {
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
};
export { isSafeCustomFilter } from "./StreamController";
export type * from "./types";

export interface ControllerSet {
	queue: QueueController;
	plugins: PluginController;
	resolve: ResolveController;
	connections: ConnectionController;
	presence: PresenceController;
	forward: ForwardController;
	stream: StreamController;
	audio: AudioController;
	fade: FadeController;
	play: PlayController;
	flow: FlowController;
	recovery: RecoveryController;
	preload: PreloadController;
	tts: TTSController;
	save: SaveController;
	detachPlayer(playerId: string): void;
	rekeyPlayer(oldId: string, newId: string): void;
	dispose(): void;
}

export function createControllers(bus: Bus): ControllerSet {
	const queue = new QueueController(bus);
	const plugins = new PluginController(bus);
	const resolve = new ResolveController(bus);
	const audio = new AudioController(bus);
	const connections = new ConnectionController(bus);
	const presence = new PresenceController(bus);
	const forward = new ForwardController(bus, connections);
	connections.setForward(forward);
	const stream = new StreamController(bus);
	const fade = new FadeController(bus, audio);
	const play = new PlayController(bus, queue, audio, forward);
	const flow = new FlowController(bus, audio, play);
	const recovery = new RecoveryController(bus, audio);
	const preload = new PreloadController(bus, queue);
	const tts = new TTSController(bus, audio, connections, forward, stream);
	const save = new SaveController(bus);

	return {
		queue,
		plugins,
		resolve,
		connections,
		presence,
		forward,
		stream,
		audio,
		fade,
		play,
		flow,
		recovery,
		preload,
		tts,
		save,
		detachPlayer(playerId: string) {
			tts.detach(playerId);
			recovery.detach(playerId);
			fade.detach(playerId);
			preload.detach(playerId);
			play.detach(playerId);
			forward.detach(playerId);
			presence.detach(playerId);
			connections.detach(playerId);
			audio.detach(playerId);
			stream.detach(playerId);
			resolve.detach(playerId);
			plugins.detach(playerId);
			queue.detach(playerId);
		},
		rekeyPlayer(oldId: string, newId: string) {
			queue.rekey(oldId, newId);
			plugins.rekey(oldId, newId);
			resolve.rekey(oldId, newId);
			stream.rekey(oldId, newId);
			audio.rekey(oldId, newId);
			connections.rekey(oldId, newId);
			presence.rekey(oldId, newId);
			forward.rekey(oldId, newId);
			play.rekey(oldId, newId);
			fade.rekey(oldId, newId);
			preload.rekey(oldId, newId);
			recovery.rekey(oldId, newId);
			tts.rekey(oldId, newId);
		},
		dispose() {
			save.dispose();
			tts.dispose();
			preload.dispose();
			recovery.dispose();
			flow.dispose();
			play.dispose();
			fade.dispose();
			audio.dispose();
			stream.dispose();
			forward.dispose();
			presence.dispose();
			connections.dispose();
			resolve.dispose();
			plugins.dispose();
			queue.dispose();
		},
	};
}
