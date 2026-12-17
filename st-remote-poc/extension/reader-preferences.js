import { DEFAULT_READER_TAGS, parseReaderTags } from './reader-tags.js';

export const READER_TAGS_KEY = 'st-remote.reader-tags.v2';
export const LEGACY_READER_TAGS_KEY = 'st-remote.reader-tags.v1';
function validated(value) {
    return typeof value === 'string' ? parseReaderTags(value) : null;
}

export function loadReaderPreferences(storage, scope) {
    const overrides = new Map();
    try {
        const saved = JSON.parse((scope ? storage?.getItem(READER_TAGS_KEY + ':' + scope) : null) ?? 'null');
        const defaultTags = validated(saved?.default);
        if (defaultTags) {
            for (const [avatar, value] of Object.entries(saved.cards ?? {}).slice(0, 250)) {
                const tags = validated(value);
                if (tags && avatar && avatar.length <= 300) overrides.set(avatar, tags);
            }
            return {defaultTags, overrides, stored:true};
        }
    } catch {}
    return {defaultTags:DEFAULT_READER_TAGS, overrides, stored:false};
}

export function saveReaderPreferences(storage, scope, preferences) {
    if (!scope || typeof storage?.setItem !== 'function') return false;
    try {
        storage.setItem(READER_TAGS_KEY + ':' + scope, JSON.stringify({
            default:preferences.defaultTags.join(', '),
            cards:Object.fromEntries([...preferences.overrides].slice(-250).map(([avatar,tags])=>[avatar,tags.join(', ')])),
        }));
        preferences.stored = true;
        return true;
    } catch { return false; }
}

export function effectiveReaderTags(preferences, avatar) {
    return preferences.overrides.get(avatar) ?? preferences.defaultTags;
}
