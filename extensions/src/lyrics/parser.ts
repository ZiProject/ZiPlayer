import type { LyricsLine, LyricsLineEntry, LyricsSyncType, LyricsWord } from "./types";

export function parseLRC(input: string): LyricsLine[] {
	const lines = input.split(/\r?\n/);
	const out: LyricsLine[] = [];
	const tag = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;
	for (const raw of lines) {
		if (!raw) continue;
		let m: RegExpExecArray | null;
		let lastIndex = 0;
		const times: number[] = [];
		while ((m = tag.exec(raw))) {
			lastIndex = tag.lastIndex;
			const min = parseInt(m[1] || "0", 10);
			const sec = parseInt(m[2] || "0", 10);
			const frac = m[3] ? parseInt(m[3].padEnd(3, "0").slice(0, 3), 10) : 0;
			times.push(min * 60_000 + sec * 1_000 + frac);
		}
		tag.lastIndex = 0;
		const text = raw
			.slice(lastIndex)
			.replace(/<\d{1,2}:\d{2}(?:\.\d{1,3})?>/g, "")
			.replace(/\s{2,}/g, " ")
			.trim();
		if (!times.length || !text) continue;
		for (const t of times) out.push({ timeMs: t, text });
	}
	out.sort((a, b) => a.timeMs - b.timeMs);
	return out;
}

export function parseTTML(ttml: string): {
	text: string;
	synced: string | null;
	lines: LyricsLineEntry[];
	syncType: LyricsSyncType;
	lang?: string | null;
} {
	const langMatch = ttml.match(/<tt\b[^>]*\bxml:lang=["']([^"']+)["']/i);
	const timingMatch = ttml.match(/<tt\b[^>]*\bitunes:timing=["']([^"']+)["']/i);
	const declaredTiming = timingMatch?.[1]?.toLowerCase();

	const lines: LyricsLineEntry[] = [];
	const pRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
	let pMatch: RegExpExecArray | null;
	let hasWordTiming = false;
	let hasSyllableHint = declaredTiming === "syllable";

	while ((pMatch = pRegex.exec(ttml))) {
		const attrs = pMatch[1] || "";
		const inner = pMatch[2] || "";

		const begin = parseTTMLTime(getXmlAttr(attrs, "begin"));
		const end = parseTTMLTime(getXmlAttr(attrs, "end"));
		const agent = getXmlAttr(attrs, "ttm:agent");
		const role = getXmlAttr(attrs, "ttm:role");
		const isBg = role === "x-bg" || undefined;

		let translation: string | undefined;
		let romanized: string | undefined;
		const words: LyricsWord[] = [];

		// Extract and strip translation / pronunciation spans first so they never leak into line text or words
		const cleanedInner = inner.replace(/<span\b([^>]*)>([\s\S]*?)<\/span>/gi, (full, sAttrs, sBody) => {
			const sRole = getXmlAttr(sAttrs || "", "ttm:role");
			if (sRole === "x-translation") {
				const txt = decodeXmlEntities(String(sBody).replace(/<[^>]+>/g, "")).trim();
				if (txt) translation = translation ? `${translation} ${txt}` : txt;
				return "";
			}
			if (sRole === "x-roman" || sRole === "x-pronunciation") {
				const txt = decodeXmlEntities(String(sBody).replace(/<[^>]+>/g, "")).trim();
				if (txt) romanized = romanized ? `${romanized} ${txt}` : txt;
				return "";
			}
			return full;
		});

		const spanRegex = /<span\b([^>]*)>([\s\S]*?)<\/span>/gi;
		let sMatch: RegExpExecArray | null;
		const lineParts: string[] = [];
		let lastSpanEnd = 0;

		while ((sMatch = spanRegex.exec(cleanedInner))) {
			const sAttrs = sMatch[1] || "";
			const sTextRaw = decodeXmlEntities(sMatch[2].replace(/<[^>]+>/g, ""));

			const between = decodeXmlEntities(cleanedInner.slice(lastSpanEnd, sMatch.index).replace(/<[^>]+>/g, ""));
			if (between && !/^\s+$/.test(between)) {
				lineParts.push(between);
			} else if (between && lineParts.length > 0 && !/\s$/.test(lineParts[lineParts.length - 1])) {
				lineParts.push(" ");
			}
			lastSpanEnd = spanRegex.lastIndex;

			const wBegin = parseTTMLTime(getXmlAttr(sAttrs, "begin"));
			const wEnd = parseTTMLTime(getXmlAttr(sAttrs, "end"));

			if (wBegin !== null) {
				hasWordTiming = true;
				// If a timed span has no trailing/leading whitespace and follows another timed span without space, it may be syllable-timed
				if (words.length > 0 && !/\s$/.test(words[words.length - 1].text) && !/^\s/.test(sTextRaw) && !between) {
					hasSyllableHint = true;
				}
				words.push({
					start: wBegin,
					end: wEnd ?? wBegin,
					text: sTextRaw,
				});
			}
			if (sTextRaw) lineParts.push(sTextRaw);
		}

		let lineText = "";
		if (lineParts.length > 0) {
			lineText = lineParts.join("").replace(/\s+/g, " ").trim();
		} else {
			const stripped = cleanedInner.replace(/<[^>]+>/g, "");
			lineText = decodeXmlEntities(stripped).replace(/\s+/g, " ").trim();
		}

		if (!lineText) continue;

		const startMs = begin ?? words[0]?.start ?? 0;
		const endMs = end ?? words[words.length - 1]?.end;

		lines.push({
			start: startMs,
			...(typeof endMs === "number" ? { end: endMs } : {}),
			text: lineText,
			...(words.length ? { words } : {}),
			...(isBg ? { isBg } : {}),
			...(agent ? { vocalist: agent } : {}),
			...(translation ? { translation } : {}),
			...(romanized ? { romanized } : {}),
		});
	}

	lines.sort((a, b) => a.start - b.start);
	const syncType: LyricsSyncType =
		hasSyllableHint && hasWordTiming ? "syllable"
		: hasWordTiming || declaredTiming === "word" ? "word"
		: lines.length > 0 ? "line"
		: "plain";

	const text = lines
		.map((l) => l.text)
		.filter(Boolean)
		.join("\n");
	const synced = lines.length ? formatLinesToLRC(lines) : null;

	return {
		text,
		synced,
		lines,
		syncType,
		lang: langMatch?.[1] ?? null,
	};
}

export function parseEnhancedLRC(input: string): {
	text: string;
	synced: string | null;
	lines: LyricsLineEntry[];
	syncType: LyricsSyncType;
} {
	const rawLines = input.split(/\r?\n/);
	const lines: LyricsLineEntry[] = [];
	const lineTag = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;
	const wordTag = /<(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?>/g;
	let hasWordTiming = false;

	for (const raw of rawLines) {
		if (!raw.trim()) continue;
		let m: RegExpExecArray | null;
		let lastIndex = 0;
		const times: number[] = [];

		while ((m = lineTag.exec(raw))) {
			lastIndex = lineTag.lastIndex;
			times.push(parseClockParts(m[1], m[2], m[3]));
		}
		lineTag.lastIndex = 0;
		if (!times.length) continue;

		const body = raw.slice(lastIndex);
		const words: LyricsWord[] = [];
		const wordMatches: Array<{ time: number; index: number; endIndex: number }> = [];
		let wm: RegExpExecArray | null;
		while ((wm = wordTag.exec(body))) {
			wordMatches.push({
				time: parseClockParts(wm[1], wm[2], wm[3]),
				index: wm.index,
				endIndex: wordTag.lastIndex,
			});
		}
		wordTag.lastIndex = 0;

		if (wordMatches.length > 0) {
			hasWordTiming = true;
			for (let i = 0; i < wordMatches.length; i++) {
				const curr = wordMatches[i];
				const next = wordMatches[i + 1];
				const wordText = body.slice(curr.endIndex, next ? next.index : body.length);
				if (!wordText) continue;
				words.push({
					start: curr.time,
					end: next ? next.time : curr.time,
					text: wordText,
				});
			}
		}

		const cleanText = body
			.replace(/<\d{1,2}:\d{2}(?:\.\d{1,3})?>/g, "")
			.replace(/\s{2,}/g, " ")
			.trim();
		if (!cleanText) continue;

		for (const t of times) {
			lines.push({
				start: t,
				text: cleanText,
				...(words.length ? { words } : {}),
			});
		}
	}

	lines.sort((a, b) => a.start - b.start);
	const syncType: LyricsSyncType =
		hasWordTiming ? "word"
		: lines.length > 0 ? "line"
		: "plain";
	const text = lines.length ? lines.map((l) => l.text).join("\n") : stripLRCTags(input);
	const synced = lines.length ? input.trim() : null;

	return { text, synced, lines, syncType };
}

export function formatLinesToLRC(lines: LyricsLineEntry[]): string {
	return lines
		.map((l) => {
			const lineStamp = `[${formatLRCTime(l.start)}]`;
			if (l.words && l.words.length > 0) {
				const wordBody = l.words
					.map((w) => `<${formatLRCTime(w.start)}>${w.text}`)
					.join("")
					.trim();
				return `${lineStamp}${wordBody}`;
			}
			return `${lineStamp}${l.text}`;
		})
		.join("\n");
}

export function formatLRCTime(ms: number): string {
	const clamped = Math.max(0, Math.round(ms));
	const min = Math.floor(clamped / 60_000);
	const sec = Math.floor((clamped % 60_000) / 1000);
	const cs = Math.floor((clamped % 1000) / 10);
	return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

export function parseClockParts(minStr?: string, secStr?: string, fracStr?: string): number {
	const min = parseInt(minStr || "0", 10);
	const sec = parseInt(secStr || "0", 10);
	const frac = fracStr ? parseInt(fracStr.padEnd(3, "0").slice(0, 3), 10) : 0;
	return min * 60_000 + sec * 1_000 + frac;
}

export function parseTTMLTime(val?: string | null): number | null {
	if (!val) return null;
	const s = val.trim();
	if (/^\d+(?:\.\d+)?ms$/i.test(s)) {
		return Math.round(parseFloat(s));
	}
	if (/^\d+(?:\.\d+)?s?$/i.test(s)) {
		return Math.round(parseFloat(s) * 1000);
	}
	const parts = s.split(":");
	if (parts.length === 2) {
		const min = parseFloat(parts[0]);
		const sec = parseFloat(parts[1]);
		if (Number.isFinite(min) && Number.isFinite(sec)) return Math.round((min * 60 + sec) * 1000);
	}
	if (parts.length === 3) {
		const hr = parseFloat(parts[0]);
		const min = parseFloat(parts[1]);
		const sec = parseFloat(parts[2]);
		if (Number.isFinite(hr) && Number.isFinite(min) && Number.isFinite(sec)) {
			return Math.round((hr * 3600 + min * 60 + sec) * 1000);
		}
	}
	return null;
}

export function getXmlAttr(attrs: string, name: string): string | null {
	const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const m = attrs.match(new RegExp(`(?:^|\\s)${escaped}=["']([^"']*)["']`, "i"));
	return m ? decodeXmlEntities(m[1]) : null;
}

export function decodeXmlEntities(s: string): string {
	return s
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
		.replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

export function stripLRCTags(input: string): string {
	return input
		.replace(/\[(?:ti|ar|al|au|length|by|offset|re|ve):[^\]]*\]/gi, "")
		.replace(/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/g, "")
		.replace(/<\d{1,2}:\d{2}(?:\.\d{1,3})?>/g, "")
		.replace(/\r\n/g, "\n")
		.split("\n")
		.map((l) => l.trim())
		.filter(Boolean)
		.join("\n");
}

export function normalizeSyncType(raw?: string): LyricsSyncType {
	const s = String(raw || "").toLowerCase();
	if (s === "syllable") return "syllable";
	if (s === "word") return "word";
	if (s === "line") return "line";
	return "plain";
}
