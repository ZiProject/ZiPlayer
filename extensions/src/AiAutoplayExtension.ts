import { BaseExtension } from "ziplayer";
import type { Bus, ExtensionContext, Player, PlayerManager, Track, SearchResult } from "ziplayer";
import { GoogleGenerativeAI, SchemaType } from "@google/generative-ai";

/**
 * AiAutoplayExtension - Một Extension sử dụng Gemini 2.5 Flash để phân tích gu âm nhạc
 * và chuẩn bị các gợi ý bài hát tiếp theo một cách thông minh.
 */
export class AiAutoplayExtension extends BaseExtension {
	public name = "AiAutoplayExtension";
	public version = "1.1.0";
	public priority = 100;
	public player: Player | null = null;

	private readonly playerStates = new Map<Player, { history: Track[]; isAnalyzing: boolean; unsubscribe: () => void }>();
	private genAI: GoogleGenerativeAI | null = null;
	private bus: Bus | null = null;
	private manager: PlayerManager | null = null;
	private unregSearch: (() => void) | null = null;

	constructor(apiKey?: string) {
		super();
		const key = apiKey || process.env.GEMINI_API_KEY;
		if (key) {
			this.genAI = new GoogleGenerativeAI(key);
		}
	}

	/**
	 * Kích hoạt Extension
	 */
	public active(busOrContext: any, manager?: PlayerManager): boolean {
		if (!this.genAI) {
			console.warn("[AiAutoplayExtension] Gemini API Key không tìm thấy. AI sẽ không hoạt động.");
		}
		if (busOrContext && typeof busOrContext.on === "function") {
			this.bus = busOrContext as Bus;
			if (manager) this.manager = manager;
			if (!this.unregSearch && this.genAI) {
				const owner = this.bus.owner(this.name);
				this.unregSearch = owner.reg(
					"search.resolve",
					async (ctx) => {
						const query = typeof ctx.input?.query === "string" ? ctx.input.query : "";
						if (!query.startsWith("ai:") || !this.manager) return undefined;
						const realQuery = query.slice(3).trim();
						if (!realQuery) return undefined;
						return this.manager.search(realQuery, ctx.input?.requestedBy);
					},
					{
						id: `${this.name}:search`,
						stage: "main",
						priority: this.priority * 1000,
						optional: true,
						when: (ctx) => typeof ctx.input?.query === "string" && ctx.input.query.startsWith("ai:"),
					},
				);
			}
			if (this.player) this.attach(this.player.playerId, this.player);
			return true;
		}

		const player = busOrContext?.player as Player | undefined;
		if (busOrContext?.manager) this.manager = busOrContext.manager;
		if (!player) return false;
		this.attach(player.playerId, player);
		return true;
	}

	public attach(playerId: string, player: Player): void {
		this.player = player;
		if (this.playerStates.has(player)) return;
		const state = { history: [] as Track[], isAnalyzing: false, unsubscribe: () => {} };
		this.playerStates.set(player, state);
		const unsubTrack = player.bus.on(
			"track.started",
			(payload: any) => {
				const track = payload?.track as Track | undefined;
				if (!track) return;
				if (state.history.length === 0 || state.history[state.history.length - 1].url !== track.url) {
					state.history.push(track);
					if (state.history.length > 10) state.history.shift();
				}
				if (this.genAI && state.history.length >= 2 && !state.isAnalyzing) {
					void this.analyzeMusicTaste(player, state);
				}
			},
			{ playerId },
		);
		const unsubDestroy = player.bus.on("destroyed", () => this.detach(playerId), { playerId });
		state.unsubscribe = () => {
			unsubTrack();
			unsubDestroy();
		};
	}

	public detach(playerId: string): void {
		const player = [...this.playerStates.keys()].find((p) => p.playerId === playerId);
		if (!player) return;
		this.playerStates.get(player)?.unsubscribe();
		this.playerStates.delete(player);
		if (this.player === player) this.player = this.playerStates.keys().next().value ?? null;
	}

	public onDestroy(context?: ExtensionContext): void {
		if (context?.player) {
			this.detach(context.player.playerId);
			return;
		}
		this.dispose();
	}

	public dispose(): void {
		for (const state of this.playerStates.values()) {
			state.unsubscribe();
		}
		this.playerStates.clear();
		this.player = null;
		this.unregSearch?.();
		this.unregSearch = null;
	}

	private async analyzeMusicTaste(
		player: Player,
		state: { history: Track[]; isAnalyzing: boolean; unsubscribe: () => void },
	): Promise<void> {
		if (!this.genAI || player.isDestroyed || !player.queue.autoPlay) return;
		state.isAnalyzing = true;

		try {
			const model = this.genAI.getGenerativeModel({
				model: "gemini-2.5-flash",
				generationConfig: {
					responseMimeType: "application/json",
					responseSchema: {
						type: SchemaType.OBJECT,
						properties: {
							analysis: { type: SchemaType.STRING, description: "Chuỗi phân tích ngắn gọn về gu, tâm trạng" },
							suggestion: { type: SchemaType.STRING, description: "Tên bài hát - Tên nghệ sĩ xuất sắc tiếp theo" },
							reason: { type: SchemaType.STRING, description: "Lý do ngắn gọn gợi ý bài này" },
						},
						required: ["analysis", "suggestion", "reason"],
					},
				},
			});

			const historyText = state.history.map((t, i) => `${i + 1}. ${t.title} - ${t.author}`).join("\n");

			const prompt = `
                Bạn là một chuyên gia âm nhạc AI. Dựa trên lịch sử nghe nhạc gần đây của người dùng dưới đây:
                ${historyText}

                Hãy phân tích gu âm nhạc hiện tại (thể loại, tâm trạng, nhịp điệu).
                Sau đó, hãy gợi ý MỘT bài hát duy nhất phù hợp nhất để phát tiếp theo.
                ⚠️ LƯU Ý: Tuyệt đối KHÔNG ĐƯỢC gợi ý lại bất kỳ bài hát nào đã xuất hiện trong danh sách lịch sử trên.
            `;

			const result = await model.generateContent(prompt);
			if (this.playerStates.get(player) !== state) return;
			const response = await result.response;
			const text = response.text();

			const jsonMatch = text.match(/\{.*\}/s);
			if (!jsonMatch) throw new Error("AI không trả về JSON hợp lệ");

			const aiData = JSON.parse(jsonMatch[0]);
			if (typeof aiData?.suggestion !== "string" || !aiData.suggestion.trim()) {
				throw new Error("AI không trả về gợi ý bài hát hợp lệ");
			}
			player.emit("AiAutoplay", `[AI Autoplay] Gemini phân tích: ${aiData.analysis}`);
			player.emit("AiAutoplay", `[AI Autoplay] Gợi ý bài tiếp theo: ${aiData.suggestion} (${aiData.reason})`);

			const searchResult =
				this.manager ?
					await this.manager.search(aiData.suggestion, "Gemini_Autoplay_Assistant")
				:	await player.search(aiData.suggestion, "Gemini_Autoplay_Assistant");
			if (this.playerStates.get(player) !== state) return;

			if (searchResult && searchResult.tracks.length > 0) {
				const topTrack = searchResult.tracks[0];
				if (player.queue.autoPlay) {
					player.setWillNext(topTrack);
					player.emit("AiAutoplay", `[AI Autoplay] Đã ghi đè Autoplay bằng Gemini: ${topTrack.title}`);
					//	willPlay: [track: Track, upcomingTracks: Track[]];

					player.emit("willPlay", topTrack, player.queue.relatedTracks);
				}
			}
		} catch (error) {
			player.emit("AiAutoplay", `[AI Autoplay] Lỗi khi gọi Gemini:`, error);
		} finally {
			state.isAnalyzing = false;
		}
	}

	public onRegister(context: ExtensionContext): void {
		this.debugLog("info", `[AI Autoplay] Gemini Extension đã sẵn sàng (Model: gemini-2.5-flash)`);
	}

	public async provideSearch(context: ExtensionContext, payload: any): Promise<SearchResult | null> {
		if (payload.query.startsWith("ai:") && this.genAI) {
			const realQuery = payload.query.slice(3);
			// Logic tìm kiếm thông minh hơn bằng cách dùng Gemini để tinh chỉnh query
			if (!context.manager) return null;
			return context.manager.search(realQuery, payload.requestedBy);
		}
		return null;
	}
}
