// Some ST renderers take a full HTML page from a Markdown fence and mount it
// elsewhere. A remote reader must never mount that runtime or print its source.
export const OMITTED_DOCUMENT = '此楼含交互网页，手机未运行其脚本。';

function unescapeDocument(source) {
    return source.replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');
}
function isFullDocument(source) {
    const opening = source.trimStart();
    return /^(?:<!doctype\s+html\b[^>]*>\s*)?<html(?:\s|>)/i.test(opening) ||
        /^<!doctype\s+html\b[^>]*>/i.test(opening);
}
function isInteractiveFragment(source, info) {
    return /^(?:html|htm)(?:\s|$)/i.test(info.trim()) &&
        /<(?:div|section|article|main|svg|style|details|body)\b/i.test(source) &&
        /<script(?:\s|>)/i.test(source);
}

/** Protect whole document blocks before Markdown can turn them into literal code.
 *  Adjacent narration and intentionally fenced non-document examples stay intact. */
export function projectDocuments(text, emit) {
    if (!/(?:<|&lt;)(?:!doctype\b|html\b|script\b)/i.test(text)) return text;
    const fence = /(^|\n) {0,3}(`{3,}|~{3,})([^\n\r]*)\r?\n/g;
    let result = '', cursor = 0, start;
    const plain = (part) => part.replace(
        /(^|\n)[ \t]*(?:(?:<!doctype\s+html\b[^>]*>\s*)?<html(?:\s|>)[\s\S]*?<\/html\s*>|<!doctype\s+html\b[^>]*>[\s\S]*?<\/body\s*>)/gi,
        (match, boundary) => boundary + '\n' + emit(match.trim()) + '\n\n',
    );

    while ((start = fence.exec(text))) {
        const [opening, boundary, marker, info] = start;
        const contentStart = start.index + opening.length;
        const close = new RegExp('^ {0,3}' + marker[0] + '{' + marker.length + ',}[ \\t]*\\r?$', 'gm');
        close.lastIndex = contentStart;
        const end = close.exec(text);
        const candidate = text.slice(contentStart, end?.index ?? text.length);
        // Only decode entity-escaped angle brackets when the document itself was
        // encoded. Literal examples inside a normal document stay literal.
        const source = /^\s*&lt;/i.test(candidate) ? unescapeDocument(candidate) : candidate;
        result += plain(text.slice(cursor, start.index));
        if (isFullDocument(source) || isInteractiveFragment(source, info)) {
            result += boundary + '\n' + emit(source) + '\n\n';
        } else {
            result += text.slice(start.index, end ? close.lastIndex : text.length);
        }
        cursor = end ? close.lastIndex : text.length;
        fence.lastIndex = cursor;
        if (!end) break;
    }
    return result + plain(text.slice(cursor));
}

/** The full document's head and active elements never become reader content.
 *  Only a well-bounded passive body/fragment will be sent into the sanitizer. */
export function passiveDocumentBody(source) {
    const quiet = source
        .replace(/<(script|style|iframe|object|noscript|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
        .replace(/<!--([\s\S]*?)(?:-->|$)/g, '');
    if (isFullDocument(source)) return /<body(?:\s[^>]*|)>([\s\S]*?)<\/body\s*>/i.exec(quiet)?.[1] ?? '';
    return quiet;
}
