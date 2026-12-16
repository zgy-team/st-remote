// Narrow DOM adapter for the documented native floor action in 柏宝绘 v0.3.9.
// Source: b327ba261dc0fe0431c74a18dd5bb3602655aa10, floor/{actionButton,SegmentPicker}.
// No extension internals, arbitrary selectors from requests, or settings writes.
export const TAG_PROTOCOL = 2;
const compatVersion = '0.3.9';
const pickerSelector = '.bbi-picker-overlay .bbi-window[role="dialog"][aria-label="选段生成"]';
const hasTag = /<\/?bbi_image(?=\s|>|$)/i;
const completeTag = /<bbi_image>([\s\S]*?)<\/bbi_image>/gi;
const inFlight = new Set();

export function canTagFloor(row) {
    return !!row && !row.is_user && !row.is_system && typeof row.mes === 'string' &&
        !!row.mes.trim() && !hasTag.test(row.mes);
}
export function savedTagOn(rows, ref) {
    const row = rows[ref.index];
    return !!row && !row.is_user && !row.is_system &&
        rows.filter(item => item.send_date === ref.sendDate).length === 1 &&
        row.send_date === ref.sendDate && (row.swipe_id ?? 0) === ref.swipeId &&
        Array.from((row.mes ?? '').matchAll(completeTag)).some(match => !!match[1].trim());
}
export function manualTagStatus(context, api = globalThis.STBaiBaiImage) {
    if (!api) return 'TAG_PLUGIN_MISSING';
    if (api.pluginVersion !== compatVersion) return 'TAG_PLUGIN_VERSION';
    const settings = context?.extensionSettings?.baibai_image;
    if (settings?.enabled !== true) return 'TAG_PLUGIN_DISABLED';
    if (settings?.autoTag?.enabled !== false || settings?.autoTag?.autoGenerate !== false)
        return 'TAG_AUTO_SETTINGS';
    return 'ready';
}

function only(scope, selector) {
    const found = scope?.querySelectorAll(selector);
    return found?.length === 1 ? found[0] : null;
}

function untouchedPicker(dialog, index) {
    const floor = only(dialog, '.bbi-picker-floor');
    return floor?.textContent.trim() === '#' + index &&
        !Array.from(dialog.querySelectorAll('textarea,input')).some(el => el.value?.trim()) &&
        !Array.from(dialog.querySelectorAll('.bbi-picker-foot button')).some(el => el.textContent.trim() === '清空选择');
}
function pickerButton(dialog, index) {
    if (!untouchedPicker(dialog,index)) return null;
    const action = only(dialog, '.bbi-picker-foot button.bbi-btn-primary');
    return action && !action.disabled && action.textContent.trim() === 'AI 自选生成' ? action : null;
}

/** The user has already confirmed the equivalent whole-floor action on the phone. */
export async function invokeNativeTag({ doc, index, key, validate, wait, onCommit }) {
    if (inFlight.has(key)) throw Error('TAG_PENDING');
    const button = only(doc, `#chat .mes[mesid="${index}"] .extraMesButtons .bbi-tag-action[role="button"]`);
    const root = doc.getElementById('bbi-app-host')?.shadowRoot;
    if (!button || !root) throw Error('TAG_FLOOR_NOT_MOUNTED');
    if (button.dataset.running === '1' || root.querySelector('.bbi-picker-overlay')) throw Error('TAG_PENDING');
    validate();
    // A slow background tab may mount the picker after our deadline. Keep its
    // identity held unless we actually dismissed our picker or observed a result.
    inFlight.add(key);
    button.click();
    // Vue mounts the exact selector asynchronously. Never accept a pre-existing picker.
    let dialog = null;
    const deadline = Date.now() + 2500;
    do {
        await wait(70);
        dialog = only(root, pickerSelector);
    } while (!dialog && Date.now() < deadline);
    if (!dialog) throw Error('TAG_PICKER_UNAVAILABLE');
    let dispatched = false;
    try {
        validate();
        if (button.dataset.running === '1' || !button.isConnected || !dialog.isConnected) throw Error('TAG_PENDING');
        const confirm = pickerButton(dialog,index);
        if (!confirm) throw Error('TAG_PICKER_CHANGED');
        let sawRunning = false;
        const track = new MutationObserver(records => {
            if (button.dataset.running === '1' || records.some(record => record.oldValue === '1')) sawRunning = true;
        });
        // Native completion can happen before the first saved-chat poll. Record even
        // a brief start/finish; a detached button is never evidence of completion.
        track.observe(button, {attributes:true,attributeFilter:['data-running'],attributeOldValue:true});
        try {
            onCommit();
            dispatched = true;
            confirm.click();
        } catch (error) {
            track.disconnect();
            throw error;
        }
        return {
            settled: () => sawRunning && button.isConnected && button.dataset.running !== '1',
            dispose: settled => { track.disconnect(); if (settled) inFlight.delete(key); },
        };
    } catch (error) {
        // Dismiss only the intact picker we opened for this exact floor.
        if (untouchedPicker(dialog,index) && only(root,pickerSelector) === dialog) {
            const close = only(dialog, '.bbi-picker-head button[title="关闭"]');
            if (close) {
                close.click();
                // The leaving transition still owns the picker. A subsequent
                // request will also refuse while its overlay is mounted.
                if (!dispatched && button.dataset.running !== '1') inFlight.delete(key);
            }
        }
        throw error;
    }
}
