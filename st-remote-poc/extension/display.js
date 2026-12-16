// Display-only helpers. Raw chat text enters only the official formatter callback
// and is never stored in cache signatures or rendered by the fallback as HTML.

export function digest(value) {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ code, 2654435761);
        h2 = Math.imul(h2 ^ code, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

export const DISPLAY_BLOCKED_TEXT = '这条消息暂时无法安全显示。';
export const SNAPSHOT_PLACEMENT = Object.freeze({ USER_INPUT: 1, AI_OUTPUT: 2, SLASH_COMMAND: 3 });

/** Mirrors SillyTavern 1.19.0's usable-message depth calculation, using remote rows only. */
export function snapshotDepthMap(rows) {
    const total = rows.reduce((count, row) => count + (row && !row.is_system ? 1 : 0), 0);
    let seen = 0;
    return rows.map((row) => {
        if (!row || row.is_system) return null;
        return total - seen++ - 1;
    });
}

/** Message type and depth come from the fetched snapshot, never the phone's stale chat array. */
export function describeSnapshotMessage(rows, messageId, depths, fallbackName = '角色') {
    const row = rows[messageId] ?? {};
    const isUser = row.is_user === true;
    const isNarrator = row.extra?.type === 'narrator';
    const placement = isUser ? SNAPSHOT_PLACEMENT.USER_INPUT
        : isNarrator ? SNAPSHOT_PLACEMENT.SLASH_COMMAND
            : SNAPSHOT_PLACEMENT.AI_OUTPUT;
    return {
        messageId,
        name: row.name || (isUser ? '你' : fallbackName),
        isUser,
        isSystem: row.is_system === true,
        isNarrator,
        placement,
        depth: depths[messageId] ?? null,
        swipe: row.swipe_id ?? 0,
        extra: row.extra,
    };
}

/**
 * Convert one remote message through SillyTavern's display pipeline.
 * If the full formatter fails, apply its display filter alone and render that
 * result as text. If even filtering fails, keep a neutral per-message notice
 * rather than exposing raw content.
 */
export function renderDisplayMessage(raw, message, { format, filterOnly, sanitize }) {
    try {
        const html = format(
            raw,
            message.name,
            message.isSystem,
            message.isUser,
            message.messageId,
            {},
            false,
        );
        if (typeof html !== 'string') throw new Error('DISPLAY_INVALID');
        return { mode: 'html', html, degraded: false, blocked: false };
    } catch {
        try {
            const filtered = filterOnly(raw, message);
            if (typeof filtered !== 'string') throw new Error('DISPLAY_FILTER_INVALID');
            if (typeof sanitize === 'function') {
                try {
                    const html = sanitize(filtered);
                    if (typeof html !== 'string') throw new Error('DISPLAY_SANITIZE_INVALID');
                    return { mode: 'html', html, degraded: true, blocked: false };
                } catch {
                    return { mode: 'text', text: DISPLAY_BLOCKED_TEXT, degraded: true, blocked: true };
                }
            }
            return { mode: 'text', text: filtered.trim(), degraded: true, blocked: false };
        } catch {
            return { mode: 'text', text: DISPLAY_BLOCKED_TEXT, degraded: true, blocked: true };
        }
    }
}

export function displaySignature(raw, message, generation) {
    return digest([
        raw,
        message.name ?? '',
        !!message.isUser,
        !!message.isSystem,
        message.isNarrator === true,
        message.placement ?? '',
        message.depth ?? '',
        message.swipe ?? 0,
        message.messageId,
        generation,
    ]);
}

// Recognize the native 柏宝绘 wrapper even if the phone hasn't loaded its managed
// display-only regex. Keep a harmless slot; image matching still uses the source row.
export function hideImageTagPrompt(text) {
    if (typeof text !== 'string' || !/<\/?bbi_image\b/i.test(text)) return text;
    const ranges = [], openings = [];
    for (const match of text.matchAll(/<\/?bbi_image\b[^<>]*>/gi)) {
        const token = {start:match.index,end:match.index+match[0].length};
        if (match[0][1] !== '/') openings.push(token);
        else {
            const open = openings.pop();
            ranges.push({start:open?.start ?? token.start,end:token.end,paired:!!open});
        }
    }
    ranges.push(...openings);
    ranges.sort((a,b)=>a.start-b.start || b.end-a.end);
    let safe = '', cursor = 0;
    for (const range of ranges) {
        if (range.start < cursor) continue;
        safe += text.slice(cursor,range.start);
        if (range.paired) safe += '<div data-bbi-slot=""></div>';
        cursor = range.end;
    }
    return safe + text.slice(cursor);
}
