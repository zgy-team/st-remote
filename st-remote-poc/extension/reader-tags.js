// Local reader projection; never changes the source row or image matching.
export const DEFAULT_READER_TAGS = Object.freeze(['content']);
const THOUGHT = new Set(['think','thinking','thought','reasoning','analysis','prex','cot','internal','secret_note','bbi_image']);
const DROP = new Set([...THOUGHT,'script','style','template','iframe','object','embed','textarea','xmp']);
const RAW = new Set(['script','style','textarea','xmp']);
const NAME = '[A-Za-z][A-Za-z0-9_:-]{0,31}';
const ATTR = `(?:[^<>"']|"[^"]*"|'[^']*')*`;
const tokenPattern = () => new RegExp(
    '<style(?=[\\s>])' + ATTR + '>[\\s\\S]*?(?:<\\/style\\s*>|$)|`{3,}[\\s\\S]*?(?:`{3,}|$)|~{3,}[\\s\\S]*?(?:~{3,}|$)|`[^`\\n]*`|<!--[\\s\\S]*?(?:-->|$)|<\\/?' + NAME + '(?=[\\s/>])' + ATTR + '>',
    'gi',
);
const mark = new RegExp('^<(\\/?)(' + NAME + ')(?=[\\s/>])', 'i');
export function parseReaderTags(value) {
    const tags = String(value ?? '').trim().split(/[\s,，、;；]+/).map(t => t.replace(/^<|>$/g,'').toLowerCase());
    if (!tags.length || tags.length > 12 || tags.some(t => !new RegExp('^' + NAME + '$').test(t) || DROP.has(t))) return null;
    return [...new Set(tags)];
}
export function projectReaderText(raw, tags = DEFAULT_READER_TAGS) {
    const source = String(raw ?? '');
    const allowed = new Set(tags);
    const selected = [], hidden = [];
    let output = '', part = '', visible = '', cursor = 0, hasContent = false;
    for (const match of source.matchAll(tokenPattern())) {
        const text = source.slice(cursor, match.index);
        const token = match[0];
        cursor = match.index + token.length;
        if (!hidden.length) {
            if (selected.length) { part += text; visible += text; }
            else if (!text.trim()) output += text;
        }
        const tag = /^<style\b/i.test(token) ? null : token.match(mark);
        if (!tag) {
            if (!hidden.length && selected.length && !token.startsWith('<!--')) { part += token; if (!/^<style\b/i.test(token)) visible += token; }
            continue;
        }
        const closing = !!tag[1], name = tag[2].toLowerCase(), self = /\/\s*>$/.test(token);
        if (hidden.length) {
            if (closing && name === hidden.at(-1).name) {
                const node = hidden.pop();
                if (!hidden.length && node.scaffold) output += '</' + name + '>';
            } else if (!RAW.has(hidden.at(-1).name) && !closing && !self && DROP.has(name)) hidden.push({name});
            continue;
        }
        // Hide thought blocks inside whitelisted content as well. At top level,
        // empty wrappers keep compatible whole-message regex structure.
        if (DROP.has(name)) {
            if (!closing && !self) {
                const scaffold = !selected.length && THOUGHT.has(name);
                if (scaffold) output += '<' + name + '>';
                hidden.push({name,scaffold});
            }
            continue;
        }
        if (allowed.has(name)) {
            if (!closing && !self) {
                selected.push(name);
                part += '<' + name + '>';
            } else if (closing && selected.at(-1) === name) {
                selected.pop();
                part += '</' + name + '>';
                if (!selected.length) {
                    if (visible.trim() || /<(?:img|hr)\b/i.test(part)) { output += part; hasContent = true; }
                    part = ''; visible = '';
                }
            }
            continue;
        }
        if (selected.length) part += token;
    }
    return hasContent ? output : null;
}

export function unwrapReaderTags(text, tags) {
    if (!tags?.length) return text;
    // Keep renderer markup emitted by regex, remove only structural tag markers.
    const clean = n => n.replace(/[^a-z0-9_:-]/gi, '');
    const selected = tags.map(clean).join('|');
    const names = [...tags, ...THOUGHT].map(clean).join('|');
    const siblings = new RegExp('(</(?:' + selected + ')(?=[\\s>])' + ATTR + '>)\\s*(?=<(?:' + selected + ')(?=[\\s/>]))', 'gi');
    return String(text).replace(siblings, '$1\n\n')
        .replace(new RegExp('<\\/?(?:' + names + ')(?=[\\s/>])' + ATTR + '>', 'gi'), '');
}
