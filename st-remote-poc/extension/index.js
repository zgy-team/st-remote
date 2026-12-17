import { isGenerating, sendTextareaMessage } from '/script.js';
import { hasPendingFileAttachment } from '/scripts/chats.js';
import { getRegexedString, getRegexScripts } from '/scripts/extensions/regex/engine.js';
import { sameChat, parseSnapshot, cleanText, imagePaths, hasNewReply } from './model.js';
import { describeSnapshotMessage, digest, displaySignature, hideImageTagPrompt, renderDisplayMessage, snapshotDepthMap } from './display.js';
import { effectiveReaderTags, LEGACY_READER_TAGS_KEY, loadReaderPreferences, saveReaderPreferences } from './reader-preferences.js';
import { DEFAULT_READER_TAGS, parseReaderTags, projectReaderText, unwrapReaderTags } from './reader-tags.js';
import { formatSnapshotMessage, hideDocumentSources, sanitizeSnapshotHtml } from './native-display.js';
import { canRetryMissing, floorRef, matchesFloor } from './recovery.js';
import { TAG_PROTOCOL, canTagFloor, invokeNativeTag, manualTagStatus, savedTagOn } from './manual-tag.js';
import './ui-kit/nvui-api.js';

const Kit = globalThis.NVUI;
const ctx = () => globalThis.SillyTavern.getContext();
const id = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
const tab = id();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const VERSION = '0.1.22';
const SWITCH_PROTOCOL = 1;
const RECOVERY_PROTOCOL = 2;
const DESK_HINTS = Object.freeze({
    GENERATING: '电脑正在生成回复，完成后会自动恢复接单。',
    ATTACHMENT: '电脑输入框有待发送的附件，请先在电脑处理或移除。',
    MODEL_OFFLINE: '电脑的模型未连接，请先在电脑连接模型。',
    EDITING: '电脑正在编辑楼层，请先保存或取消编辑。',
    DRAFT: '电脑输入框有草稿，请先在电脑发送或清空。',
    INPUT_MISSING: '电脑聊天输入框还没就绪，请确认打开的是已保存的单人聊天。',
    BUSY: '电脑正在处理遥控任务，完成后会自动恢复接单。',
});
const deskHint = code => Object.hasOwn(DESK_HINTS, code) ? DESK_HINTS[code] : '';
const SEND_RETRY_MS = 120_000;
const MAX_ROWS = 30;
const BOTTOM_GAP = 80;
const FIRST_ROWS = 2;
const HISTORY_CHUNK = 2;
const localLog = [];
const seen = new Set();
const displayCache = new Map();
let displayScopeSequence = 0;
const imageRatios = new Map();
let mode = 'off', pinned = null, pinnedNames = null, busy = false, sending = false, retry = null;
let recoveryRetry = null, chatSwitch = null;
let draftScope = '', restoredPending = null;
const draftMemory = new Map();
const DRAFT_KEEP_MS = 6 * 60 * 60_000;
let observation = null, latestError = '', revision = 0, tickRunning = false;
let refreshRequested = false, tickController = null;
let phoneSync = 'pending';
let visibleRows = new Map();
let latestSnapshot = [];
let hasRendered = false, snapshotVersion = null, currentGeneration = '';
let followingBottom = true, scrollAnchor = null, scrollRaf = 0, settleRaf = 0;
let logDirty = true, logFrame = 0;
let historyFill = null, historyFillTimer = 0;
const pendingPictureObservation = new Set();
let pictureObserveFrame = 0;
let pictureViewer = null;
let displayNeedsDepth = false;
let announcedJob = '', noticeTimer = 0;

const CODES = {
    SWITCH_WORKER_CHANGED: '电脑出现草稿、编辑或生成等忙碌状态，已取消切聊',
    SWITCH_TARGET_UNAVAILABLE: '只能切换到同一角色下已保存的聊天', SWITCH_DONE: '电脑已切到目标聊天',
    queued: '手机请求已入队', claimed: '电脑已认领', replied: '回复已保存',
    done: '电脑已保存回复和图', image_timeout: '已保存回复，但未观察到图片', IMAGE_SAVED: '柏宝绘图已写回', IMAGE_NOT_OBSERVED: '等待配图超时',
    blocked: '任务未执行', unknown: '结果未知，请在电脑检查后再决定是否重发',
    REPLY_SAVED: '服务端快照已查到新回复', QUEUE_EXPIRED: '排队已过期',
    RECEIPT_TIMEOUT: '电脑回执超时', LOCAL_CONTEXT_CHANGED: '电脑聊天或编辑状态已改变',
    VERIFY_LOCALLY: '原生发送后的结果无法确认',
    WORKER_OFFLINE: '电脑未接入当前聊天', WORKER_BUSY: '已有任务进行中',
    WORKER_NOT_READY: '电脑在线但尚不能接单：检查草稿、编辑状态与模型连接',
    QUEUE_RESET: '服务端队列已重启，旧请求没有重投；请先确认电脑是否已经执行',
    VERSION_MISMATCH: '请同时升级服务端插件和前端扩展',
    ANOTHER_WORKER: '已有另一个电脑接单页', LOGIN_REQUIRED: '酒馆会话已失效',
    SNAPSHOT_UNAVAILABLE: '未取得有效聊天快照；保留上次画面',
    SNAPSHOT_MISMATCH: '电脑内存和已保存的聊天不同，请在电脑核对后重开聊天',
    API_UNREACHABLE: '无法联系服务端插件', ROUTE_OFF: '服务端插件未加载或会话失效',
    IMAGE_ERROR: '图卡资源加载失败', IMAGE_RETRY: '图卡暂未就绪，手机正在重试加载', TEXT_VISIBLE: '手机已渲染新回复',
    IMAGE_VISIBLE: '手机已加载新图', BBI_UNMATCHED: '检测到柏宝绘元数据，但当前 swipe 没有匹配的图片',
    TAG_PLUGIN_MISSING: '电脑没有加载柏宝绘',
    TAG_PLUGIN_VERSION: '此按钮仅兼容柏宝绘 v0.3.9，请核对电脑版本',
    TAG_PLUGIN_DISABLED: '请先在电脑启用柏宝绘',
    TAG_AUTO_SETTINGS: '请在电脑柏宝绘关闭「自动生成 tag」和「自动生成图片」后再试',
    TAG_FLOOR_NOT_MOUNTED: '电脑还没加载这一楼的原生按钮，请先在电脑翻到该楼',
    TAG_PICKER_UNAVAILABLE: '未确认选段窗口。若电脑随后弹出选段，请取消后重新开启接单。',
    TAG_PICKER_CHANGED: '原生选段窗口不是本楼的首次整楼生成，没有点击确认',
    TAG_ALREADY_EXISTS: '这楼已有 tag、不是助手回复，或已编辑；没有覆盖原内容',
    TAG_PENDING: '本楼任务或原生弹窗未结束，请先在电脑核对',
    TAG_NO_CHANGE: '柏宝绘已结束，未写入新 tag，可查看电脑端提示。',
    TAG_NOT_OBSERVED: '没检测到已写入的 tag；请在电脑查看柏宝绘结果，不会自动重试',
    TAG_START: '已点击电脑柏宝绘原生楼层按钮',
    TAG_SAVED: '电脑已保存本楼的 tag',
    REPLY_SAVED_MANUAL: '文字已保存，可按楼手动生成 tag',
    WORKER_ARMED: '电脑接单模式已开启', REMOTE_OPEN: '手机遥控模式已开启',
    DISARMED: '已停止', WAIT_CONTEXT: '等待打开原测试聊天',
    SEND_START: '电脑调用原生发送入口', REQUEST_RETRY: '请求回执未知，重试会复用原编号',
    SNAPSHOT_OK: '聊天快照读取成功', NETWORK_TIMEOUT: '网络请求超时', OFFLINE: '手机离线，等待网络恢复', ONLINE: '网络已恢复，正在补齐',
    DISPLAY_FALLBACK: '原生显示转换失败，已按显示过滤结果纯文本降级',
    DISPLAY_BLOCKED: '原生显示过滤失败，已隐藏该楼内容',
    RECOVERY_DELETE_DONE: '电脑已删除最后一条回复', RECOVERY_ROLL_DONE: '电脑已完成重新 Roll',
    RECOVERY_EDIT_DONE: '电脑已保存楼层编辑', EDIT_SAVED: '编辑后的楼层已保存',
    MESSAGE_DELETED: '回复已从电脑聊天删除', ROLL_FINISHED: '电脑已重新生成回复',
    CONFIRM_DELETE: '再点一次确认删除电脑最后回复', RECOVERY_START: '电脑开始执行恢复操作',
    UNSUPPORTED_CHAT: '当前会话类型或聊天参数不受支持', INVALID_MESSAGE: '输入内容或目标楼层不符合要求',
    INVALID_WORKER: '电脑接单页标识无效', TEST_QUEUE_LIMIT: '队列已满，请稍后再试',
    CLAIM_UNAVAILABLE: '任务认领已失效，请刷新两端后重试', INVALID_RESULT: '任务结果状态无效',
    REQUEST_CONFLICT: '请求编号与当前聊天冲突', REQUEST_ABORTED: '读取已取消',
    NOT_READY: '电脑在线但当前不能执行：检查原生输入框、草稿、编辑状态、生成状态和模型连接',
    BUSY: '已有任务正在执行，请等待完成后再操作',
    SNAPSHOT_MISMATCH_DETAIL: '电脑内存与已保存聊天不一致，请先在电脑核对聊天',
    ROLL_NO_REPLY_DETAIL: '电脑已执行重新 Roll，但没有观察到新的非空回复',
    DELETE_NOT_OBSERVED: '已调用删除，但未观察到该楼层从聊天中消失',
    EDIT_NOT_OBSERVED: '已提交编辑，但未观察到电脑保存后的文本',
};
function log(code, job = '', meta = {}) {
    localLog.push({ time: new Date().toISOString(), code, job, ...meta });
    if (localLog.length > 150) localLog.shift();
    scheduleLogRender();
}
const once = (key, code, job, meta) => {
    if (!seen.has(key)) { seen.add(key); log(code, job, meta); }
};
const viewOnce = (key, code) => once(`view:${revision}:${key}`, code, '', { scope:'phone_view' });
function current(c = ctx()) {
    if (c.groupId || c.characterId == null) return null;
    const avatar = c.characters?.[c.characterId]?.avatar;
    const chat = c.getCurrentChatId?.() ?? c.chatId;
    return typeof avatar === 'string' && !!avatar && typeof chat === 'string' && chat.trim() ? { avatar, chat } : null;
}
function pageNames(c, target) {
    const nonempty = value => typeof value === 'string' ? value.trim() : '';
    if (c.groupId) {
        const group = c.groups?.find(group => String(group.id) === String(c.groupId));
        return { card: '群聊，不使用单人角色卡', chat: nonempty(group?.name) || '未命名群聊' };
    }
    const card = c.characterId == null ? null : c.characters?.[c.characterId];
    return {
        card: nonempty(card?.name) || nonempty(card?.data?.name) ||
            nonempty(card?.avatar).replace(/\.(png|webp|jpe?g)$/i, '') || '未选择角色卡',
        chat: target?.chat || '未打开单人聊天',
    };
}
function node(tag, cls = '', content = '') {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = content;
    return el;
}
function btn(text, action, primary = false) {
    const b = node('button', 'nvui-btn' + (primary ? ' is-primary' : ''), text);
    b.type = 'button';
    b.addEventListener('click', action);
    return b;
}
function errorCode(err) {
    const code = err?.message ?? '';
    return /^[A-Z0-9_]{3,45}$/.test(code) ? code : 'API_UNREACHABLE';
}
async function post(url, body, signal) {
    try {
        const timeout = AbortSignal.timeout(8000);
        const r = await fetch(url, {
            method: 'POST', headers: ctx().getRequestHeaders(), body: JSON.stringify(body),
            cache: 'no-store', credentials: 'same-origin',
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        const json = await r.json().catch(() => null);
        if (!r.ok || !json) {
            const err = Error(json?.error ?? (r.status === 404 ? 'ROUTE_OFF' : r.status === 401 || r.status === 403 ? 'LOGIN_REQUIRED' : 'API_UNREACHABLE'));
            err.http = r.status;
            throw err;
        }
        return json;
    } catch (e) {
        if (e?.name === 'TimeoutError') throw Error('NETWORK_TIMEOUT');
        if (e?.name === 'AbortError') { const err = Error('REQUEST_ABORTED'); err.aborted = true; throw err; }
        throw e;
    }
}
const request = (route, target, extra = {}, signal) => post('/api/plugins/st-remote-poc/' + route, { target, ...extra }, signal);
const readChat = async (target, signal) => parseSnapshot(await post('/api/chats/get', { avatar_url: target.avatar, file_name: target.chat }, signal));

const panel = Kit.createPanel({
    id: 'st-remote-poc', title: 'st-remote', version: VERSION,
    tabs: [{ key: 'chat', label: '遥控', icon: 'fa-solid fa-comments' },
           { key: 'logs', label: '诊断', icon: 'fa-solid fa-list' }],
    onClose: onPanelClose,
});
panel.dialog.classList.add('st-remote-workspace');
const launcher = btn('st-remote · 跨设备遥控', () => {
    panel.open();
    syncReaderViewport();
    update();
    setTimeout(() => { scheduleLogRender(); if (mode === 'phone') resumePhone(); }, 0);
});
launcher.id = 'st-remote-poc-open';
const dock = document.querySelector('#extensionsMenu') ?? document.querySelector('#extensions_settings2');
(dock ?? document.body).append(launcher);
const connected = node('p', 'nvui-remote-state', '未启用。请先打开一个已保存的单人聊天。');
connected.setAttribute('role', 'status');
const notice = node('div', 'nvui-remote-notice');
notice.hidden = true;
notice.setAttribute('role', 'alert');
notice.setAttribute('aria-live', 'polite');
const modeLabel = node('p', 'nvui-remote-mode-label', '本页模式：未启用');
function contextCard(label) {
    const list = node('dl', 'nvui-remote-context');
    list.setAttribute('aria-label', label);
    const addField = (title, key) => {
        const row = node('div');
        const value = node('dd');
        value.dataset.field = key;
        row.append(node('dt', '', title), value);
        list.append(row);
        return value;
    };
    return { list, card: addField('角色卡', 'card'), chat: addField('聊天', 'chat') };
}
const pageInfo = contextCard('当前页面');
const boundInfo = contextCard('原绑定聊天');
const boundTitle = node('strong', '', '仍绑定在原聊天');
const boundSection = node('div', 'nvui-remote-bound');
boundSection.hidden = true;
const switchButton = btn('让电脑切到当前聊天', () => void startChatSwitch());
const switchProgress = node('p','nvui-remote-switch-progress');
switchProgress.setAttribute('role','status');
switchProgress.hidden = switchButton.hidden = true;
boundSection.append(boundTitle, boundInfo.list, switchButton);
function showContext(info, names) {
    for (const key of ['card', 'chat']) {
        const el = info[key];
        setText(el, names[key]);
        if (el.title !== names[key]) el.title = names[key];
    }
}
const roleBar = node('div', 'nvui-remote-actions nvui-remote-modes');
roleBar.setAttribute('role', 'group');
roleBar.setAttribute('aria-label', '选择本页模式');
const computerMode = btn('电脑接单', () => setRole('worker'));
const phoneMode = btn('手机遥控', () => setRole('phone'));
const stopMode = btn('退出当前模式', () => setRole('off'));
stopMode.classList.add('is-ghost', 'nvui-remote-exit');
roleBar.append(computerMode, phoneMode, stopMode);
const stream = node('div', 'nvui-remote-stream');
stream.setAttribute('aria-label', '当前聊天的只读预览');
stream.setAttribute('data-st-remote-stream', '');
const input = node('textarea', 'nvui-input');
input.placeholder = '发给电脑酒馆（纯文本）';
input.setAttribute('aria-label', '发给电脑酒馆');
input.maxLength = 4000;
input.rows = 2;
const submit = btn('发送到电脑', () => void submitMessage(), true);
const composer = node('div', 'nvui-remote-actions nvui-remote-compose');
const composeRow = node('div', 'nvui-remote-compose-row');
composeRow.append(input, submit);
composer.append(composeRow);
input.addEventListener('input', () => { if (!retry && !restoredPending) rememberDraft(input.value); });
const clearPending = btn('已核对电脑，解除发送限制', () => {
    if (!restoredPending || !sameChat(pinned, current())) return;
    restoredPending = null;
    input.value = '';
    rememberDraft('');
    update();
});
clearPending.hidden = true;
const restorePendingDraft = btn('确认电脑没收到，恢复草稿', () => {
    if (!restoredPending || !sameChat(pinned,current()) || !input.value) return;
    restoredPending = null;
    rememberDraft(input.value);
    update();
});
restorePendingDraft.hidden = true;
composer.append(restorePendingDraft, clearPending);
const recoveryBar = node('div', 'nvui-remote-actions nvui-remote-recovery');
const recoveryQuery = btn('查询／重试原楼层操作', () => void queryRecovery());
recoveryBar.append(recoveryQuery);
const detail = document.createElement('dialog');
detail.className = 'nvui-remote-detail';
detail.setAttribute('aria-label', '楼层消息详情与编辑');
const detailHeader = node('div', 'nvui-remote-detail-header');
const detailTitle = node('strong', 'nvui-remote-detail-title');
const detailBack = btn('返回遥控面板', closeFloorDetail);
detailHeader.append(detailTitle, detailBack);
const detailView = node('div', 'nvui-remote-message-text nvui-remote-detail-text');
const detailNotice = node('div', 'nvui-remote-notice nvui-remote-detail-notice');
detailNotice.hidden = true;
detailNotice.setAttribute('role', 'alert');
const detailEditor = node('textarea', 'nvui-input nvui-remote-detail-editor');
detailEditor.setAttribute('aria-label', '编辑此楼原文');
detailEditor.rows = 10;
detailEditor.maxLength = 20000;
detailEditor.hidden = true;
const detailActions = node('div', 'nvui-remote-actions');
const detailEditButton = btn('编辑电脑此楼', () => beginDetailEdit());
const detailSaveButton = btn('保存到电脑', () => void saveFloorEdit(), true);
const detailCancelEditButton = btn('取消编辑', () => endDetailEdit());
const detailDeleteButton = btn('删除电脑此楼', () => armDetailDelete());
const detailRollButton = btn('让电脑重新生成此楼', () => void rollFloorFromDetail());
const detailTagButton = btn('柏宝绘：生成 tag', armTagConfirm);
detailTagButton.hidden = true;
const detailTagHint = node('p', 'nvui-remote-tag-hint');
detailTagHint.hidden = true;
const detailTagConfirm = node('div', 'nvui-remote-tag-confirm');
detailTagConfirm.hidden = true;
const detailTagQuestion = node('p', 'nvui-remote-tag-question');
detailTagQuestion.setAttribute('role','status');
const detailTagConfirmActions = node('div', 'nvui-remote-tag-confirm-actions');
const detailTagConfirmButton = btn('确认生成 tag', () => void tagFloorFromDetail(), true);
const detailTagCancelButton = btn('取消', () => { clearTagConfirm(); update(); detailTagButton.focus(); });
detailTagConfirmActions.append(detailTagCancelButton,detailTagConfirmButton);
detailTagConfirm.append(detailTagQuestion,detailTagConfirmActions);
let tagConfirmRef = null, tagConfirmTimer = 0;
detailSaveButton.hidden = true;
detailCancelEditButton.hidden = true;
const detailQuery = btn('查询／重试原楼层操作', async () => {
    const action = recoveryRetry?.action;
    if (await queryRecovery() && action !== 'edit') closeFloorDetail();
    else if (detail.open) mirrorNoticeToDetail();
});
const swipePicker = node('select', 'nvui-input');
swipePicker.setAttribute('aria-label', '预览已有回复');
const swipeLabel = node('label', 'nvui-remote-swipe-label', '预览已有回复（只在手机查看）');
swipeLabel.append(swipePicker);
swipeLabel.hidden = true;
swipePicker.addEventListener('change', previewSwipe);
const deleteExcerpt = node('p', 'nvui-remote-delete-excerpt');
deleteExcerpt.hidden = true;
detail.addEventListener('cancel', event => { event.preventDefault(); closeFloorDetail(); });
detailActions.append(detailTagButton, detailEditButton, detailSaveButton, detailCancelEditButton, detailDeleteButton, detailRollButton, detailQuery);
detail.append(detailHeader, detailNotice, swipeLabel, detailView, deleteExcerpt, detailTagHint, detailTagConfirm, detailActions, detailEditor);
document.body.append(detail);
let readerTags = DEFAULT_READER_TAGS, readerTagPreferences = loadReaderPreferences(null,''), readerPrefsScope = '', settingsAvatar = '';
const readerTagsDialog = node('dialog', 'nvui-remote-reader-tag-dialog');
readerTagsDialog.setAttribute('aria-label', '正文显示设置');
const readerTagsForm = node('form', 'nvui-remote-reader-tag-form');
const readerTagsLabel = node('label', '', '只看这些正文标签');
const readerTagsField = node('input', 'nvui-input');
readerTagsField.type = 'text';
readerTagsField.maxLength = 400;
readerTagsField.autocomplete = 'off';
readerTagsField.setAttribute('aria-label', '只看这些正文标签');
readerTagsField.placeholder = '<content>, <story-body>';
readerTagsLabel.append(readerTagsField);
const readerTagsScope = node('select','nvui-input');
readerTagsScope.setAttribute('aria-label','标签应用范围');
for (const [code,label] of [['card','当前角色'], ['default','默认（全部角色）']]) {
    const opt = node('option','',label);
    opt.value = code;
    readerTagsScope.append(opt);
}
const readerTagsScopeLabel = node('label','','应用范围');
readerTagsScopeLabel.append(readerTagsScope);
const readerTagsActive = node('p','nvui-remote-reader-tag-active');
readerTagsActive.setAttribute('role','status');
const readerTagsMessage = node('p','nvui-remote-reader-tag-message','多个标签用逗号分隔。没有匹配的正文时，只提示，不显示原文。');
const readerTagsSave = node('button','nvui-btn is-primary','保存标签');
readerTagsSave.type = 'submit';
const readerTagsActions = node('div','nvui-remote-actions');
const readerTagsReset = btn('恢复默认', () => commitReaderTags(true));
const readerTagsMigrate = btn('导入旧标签', () => {
    const tags = legacyReaderTags();
    if (!tags) return;
    readerTagsScope.value = 'default';
    showReaderTagScope();
    readerTagsField.value = labelReaderTags(tags);
    readerTagsField.focus();
});
const readerTagsPreset = btn('填入 <content>', () => {
    readerTagsField.setCustomValidity('');
    readerTagsField.value = '<content>';
    readerTagsField.focus();
});
readerTagsActions.append(readerTagsPreset, readerTagsMigrate, readerTagsReset, readerTagsSave);
const readerTagsHeader = node('div','nvui-remote-detail-header');
readerTagsHeader.append(node('strong','','正文显示'), btn('返回阅读', closeReaderTags));
readerTagsForm.append(readerTagsActive, readerTagsScopeLabel, readerTagsLabel, readerTagsMessage, readerTagsActions);
readerTagsDialog.append(readerTagsHeader,readerTagsForm);
document.body.append(readerTagsDialog);
const readerTagsTrigger = btn('正文标签',openReaderTags);
readerTagsTrigger.classList.add('nvui-remote-reader-tag-trigger');
readerTagsTrigger.setAttribute('aria-haspopup','dialog');

function localReaderStorage() { try { return window.localStorage; } catch { return null; } }
function bindReaderPrefs(scope) {
    const safe = typeof scope === 'string' && /^[a-f0-9]{64}$/.test(scope) ? scope : '';
    if (safe === readerPrefsScope) return;
    closeReaderTags(false);
    readerPrefsScope = safe;
    readerTagPreferences = loadReaderPreferences(localReaderStorage(),safe);
    readerTags = effectiveReaderTags(readerTagPreferences, pinned?.avatar);
}
function legacyReaderTags() {
    if (!readerPrefsScope) return null;
    try { return parseReaderTags(localReaderStorage()?.getItem(LEGACY_READER_TAGS_KEY)); } catch { return null; }
}
const labelReaderTags = tags => tags.map(tag => '<' + tag + '>').join('、');
function showReaderTagScope() {
    const prefs = readerTagPreferences;
    const card = readerTagsScope.value === 'card';
    readerTagsField.value = labelReaderTags(card ? effectiveReaderTags(prefs, settingsAvatar) : prefs.defaultTags);
    readerTagsField.setCustomValidity('');
    readerTagsMigrate.hidden = !legacyReaderTags();
    setText(readerTagsReset, card ? '跟随默认' : '恢复 <content>');
    setText(readerTagsActive,`当前显示：${labelReaderTags(readerTags)} · ${prefs.overrides.has(settingsAvatar) ? '角色专用' : '默认'}${readerPrefsScope ? '' : ' · 暂仅本页，更新服务端后可保存'}`);
}
function openReaderTags() {
    if (readerTagsDialog.open || mode !== 'phone' || !sameChat(pinned,current())) return;

    settingsAvatar = pinned.avatar;
    readerTagsScope.value = 'card';
    showReaderTagScope();
    readerTagsDialog.showModal();
}
function closeReaderTags(restoreFocus = true) {
    if (!readerTagsDialog.open) return;
    readerTagsDialog.close();
    settingsAvatar = '';
    if (restoreFocus && !readerTagsTrigger.hidden) readerTagsTrigger.focus({preventScroll:true});
}
function commitReaderTags(reset = false) {
    if (!readerTagsDialog.open || mode !== 'phone' || settingsAvatar !== pinned?.avatar || !sameChat(pinned,current())) return;
    const next = reset ? DEFAULT_READER_TAGS : parseReaderTags(readerTagsField.value);
    if (!next) {
        readerTagsField.setCustomValidity('用逗号分隔正文标签，例如 <content>, <story-body>。不能填思考或脚本标签。');
        readerTagsField.reportValidity();
        return;
    }
    const prefs = readerTagPreferences;
    if (readerTagsScope.value === 'card') {
        if (reset) prefs.overrides.delete(settingsAvatar);
        else prefs.overrides.set(settingsAvatar,next);
    } else prefs.defaultTags = next;
    const storage = localReaderStorage();
    const saved = saveReaderPreferences(storage,readerPrefsScope,prefs);
    if (saved && readerTagsScope.value === 'default') {
        try { storage.removeItem(LEGACY_READER_TAGS_KEY); } catch {}
    }
    readerTags = effectiveReaderTags(prefs,settingsAvatar);
    closeReaderTags();
    update();
    if (!saved && readerPrefsScope) showNotice('本次已应用，浏览器未能保存正文标签。','error',false,notice);
    if (hasRendered) {
        currentGeneration = displayGeneration();
        showRows(latestSnapshot,currentGeneration);
    }
}
readerTagsForm.addEventListener('submit',event => {event.preventDefault();commitReaderTags();});
readerTagsField.addEventListener('input', () => readerTagsField.setCustomValidity(''));
readerTagsScope.addEventListener('change',showReaderTagScope);
readerTagsDialog.addEventListener('cancel',event=>{event.preventDefault();closeReaderTags();});
const readerDetails = node('details', 'nvui-remote-reader-details');
const readerSummary = node('summary', 'nvui-remote-reader-summary');
readerDetails.open = true;
readerDetails.append(readerSummary, modeLabel, roleBar, pageInfo.list);
const readerHeader = node('div', 'nvui-remote-reader-header');
const readerTop = node('div', 'nvui-remote-reader-top');
const readerFocus = btn('专注阅读', () => setReadingFocus(readerFocus.getAttribute('aria-pressed') !== 'true'));
readerFocus.classList.add('nvui-remote-reader-focus');
readerFocus.setAttribute('aria-pressed', 'false');
readerDetails.addEventListener('toggle', () => {
    if (readerDetails.open && readerFocus.getAttribute('aria-pressed') === 'true') setReadingFocus(false);
});
readerTop.append(readerDetails, readerTagsTrigger, readerFocus);
readerHeader.append(readerTop, boundSection, switchProgress, connected, notice);
panel.addNode('chat', readerHeader);
const newContent = btn('有新内容 ↓', jumpToNewContent);
newContent.classList.add('nvui-remote-new-content');
newContent.hidden = true;
const historyBar = node('div', 'nvui-remote-actions nvui-remote-history-nav');
const earlier = btn('更早的楼层', () => browseHistory(-1));
const later = btn('较新的楼层', () => browseHistory(1));
const latest = btn('回到最新', () => browseHistory(0));
const historyRange = node('span', 'nvui-remote-history-range');
historyBar.hidden = true;
const historyButtons = node('div', 'nvui-remote-history-buttons');
historyButtons.append(earlier, later, latest);
historyBar.append(historyRange, historyButtons);
panel.addNode('chat', historyBar);
panel.addNode('chat', stream);
panel.addNode('chat', newContent);
panel.addNode('chat', recoveryBar);
panel.addNode('chat', composer);
const chatPane = stream.closest('.nvui-tabpane');
chatPane.classList.add('nvui-remote-chatpane');
const versionInfo = node('p', 'nvui-remote-version');
const changesLink = node('a', 'nvui-remote-changes', '查看版本更新记录');
changesLink.href = 'https://github.com/zgy-team/st-remote/blob/main/st-remote-poc/CHANGELOG.md';
changesLink.target = '_blank';
changesLink.rel = 'noopener noreferrer';
const logHeader = node('div', 'nvui-remote-log-head');
logHeader.append(versionInfo, changesLink);
panel.addNode('logs', logHeader);
const list = node('pre', 'nvui-remote-logs');
const logBar = node('div', 'nvui-remote-actions nvui-remote-log-tools');
const filter = node('select', 'nvui-input');
filter.setAttribute('aria-label', '日志筛选');
for (const [value, label] of [['all', '全部'], ['job', '仅任务'], ['view', '仅手机画面'], ['error', '仅提示与失败']]) {
    const option = node('option', '', label);
    option.value = value;
    filter.append(option);
}
filter.addEventListener('change', () => { logDirty = true; renderLog(); });
logBar.append(filter, btn('导出脱敏 JSON', exportLog), btn('清除本页日志', () => { localLog.length = 0; logDirty = true; scheduleLogRender(); }));
panel.addNode('logs', node('p', 'nvui-remote-log-help', '任务回执和手机画面分开记录。手机画面不带任务编号，不能仅凭此判断某轮成功；请核对对应楼层和 swipe。日志不记录正文、图片地址、账号名或密钥。'));
panel.addNode('logs', logBar);
panel.addNode('logs', list);
panel.panel.addEventListener('click', (event) => {
    if (event.target.closest?.('.nvui-tab,.nvui-bottom-nav-item')) setTimeout(scheduleLogRender, 0);
});
let activeSwipe = 0, viewingSwipe = 0;
let detailEditJob = '', detailIndex = -1, detailRef = null, detailOriginal = '', detailConfirmDelete = false, detailConfirmTimer = 0;
function diagnostic() {
    const steps = (observation?.jobs ?? []).flatMap(j => j.steps.map(s => ({
        time: new Date(s.time).toISOString(), code: s.state, reason: s.reason, job: j.id.slice(0, 8),
    })));
    return [...localLog, ...steps].sort((a,b) => a.time.localeCompare(b.time));
}
function scheduleLogRender() {
    logDirty = true;
    if (!panel.dialog.open || panel.activeTab !== 'logs' || logFrame) return;
    logFrame = requestAnimationFrame(() => { logFrame = 0; renderLog(); });
}
function renderLog() {
    if (!panel.dialog.open || panel.activeTab !== 'logs') { logDirty = true; return; }
    const onlyProblem = new Set(['blocked','unknown','BBI_UNMATCHED','WAIT_CONTEXT','REQUEST_RETRY']);
    const text = diagnostic().filter(r =>
        filter.value === 'all' || (filter.value === 'job' && r.job) || (filter.value === 'view' && r.scope === 'phone_view') ||
        (filter.value === 'error' && (onlyProblem.has(r.code) || /ERROR|TIMEOUT|UNAVAILABLE|OFFLINE|MISMATCH|UNREACHABLE|BLOCKED|INVALID/.test(r.code))))
        .map(r => `${r.time.slice(11,23)}  ${r.job || (r.scope === 'phone_view' ? '画面未关联' : '--------')}  ${CODES[r.code] || r.code}${r.reason ? ' · '+(CODES[r.reason] || r.reason) : ''}${r.http ? ' · HTTP '+r.http : ''}`).join('\n') || '暂无诊断事件';
    if (list.textContent !== text) list.textContent = text;
    logDirty = false;
}
function exportLog() {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ version:VERSION, serverVersion:observedServerVersion(), mode, events:diagnostic() }, null, 2)], { type:'application/json' }));
    const a = node('a');
    a.href = url;
    a.download = 'st-remote-log.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
}
function codeText(code) {
    return CODES[code] || code || '未知错误';
}
function showNotice(text, kind = 'info', persist = kind === 'error', target = notice) {
    if (!text) return;
    target.hidden = false;
    target.textContent = text;
    target.dataset.kind = kind;
    if (target === notice) {
        if (noticeTimer) clearTimeout(noticeTimer);
        noticeTimer = 0;
        if (!persist) noticeTimer = setTimeout(() => { notice.hidden = true; notice.textContent = ''; noticeTimer = 0; }, 6000);
    }
}
function notify(code, detail = '', kind = 'info', persist = kind === 'error') {
    showNotice(codeText(code) + (detail ? ` · ${detail}` : ''), kind, persist, notice);
}
function recoveryBlockedReason() {
    if (!sameChat(pinned, current())) return '当前页面不在遥控的原聊天';
    if (navigator.onLine === false) return '手机当前离线，等待联网后再操作';
    if (phoneSync !== 'current' || document.hidden) return '正在确认电脑状态，请稍候';
    if (observation?.recoveryProtocol !== RECOVERY_PROTOCOL) return '请同时升级服务端插件和前端扩展';
    if (retry || restoredPending) return '请先核对上一条发送请求';
    if (recoveryRetry) return recoveryRetry.action === 'tag' ? '请先查询上一次生成 tag 的结果，不会重跑。' : '上一操作结果未知，请先点击对应的“查询／重试”按钮';
    if (!observation?.online) return '电脑接单页尚未在线';
    const last = observation?.jobs?.at(-1);
    if (['queued','claimed','replied'].includes(last?.state)) return '电脑正在处理上一任务，请等待完成';
    if (!observation?.ready) return '电脑暂时不能执行：请检查原生输入框、草稿、编辑状态、生成状态和模型连接';
    if (chatSwitch) return '电脑正在处理切聊，请稍候';
    if (sending) return '正在提交，请稍候';
    return '';
}
function announceJob(job) {
    if (!job) return;
    const key = `${job.id}:${job.state}:${job.action ?? 'send'}`;
    if (key === announcedJob) return;
    announcedJob = key;
    const reason = job.reason || job.steps?.at(-1)?.reason || '';
    const terminalProblem = job.state === 'blocked' || job.state === 'unknown';
    const kind = terminalProblem ? 'error' : job.state === 'done' || job.state === 'replied' ? 'success' : 'info';
    const detail = reason && !['REPLY_SAVED','IMAGE_SAVED','IMAGE_NOT_OBSERVED','REPLY_SAVED_MANUAL','TAG_SAVED','TAG_NO_CHANGE'].includes(reason) ? codeText(reason) : '';
    showNotice(jobLabel(job) + (detail ? ` · ${detail}` : ''), kind, terminalProblem, notice);
}
function recoveryTarget(action, index = latestSnapshot.length - 1) {
    if (!hasRendered) return null;
    const ref = floorRef(latestSnapshot, index);
    return matchesFloor(latestSnapshot, ref, action) ? { action, ref } : null;
}

function jobLabel(job) {
    if (!job) return '';
    if (job.action === 'switch') {
        return {queued:'切聊已排队',claimed:'电脑正在切聊',done:'电脑已切到目标聊天',blocked:'电脑没有执行切聊',unknown:'切聊结果未知，请在电脑核对'}[job.state] ?? job.state;
    }
    if (job.action === 'delete') {
        return { queued:'删除请求已入队', claimed:'电脑正在删除回复', done:'电脑已删除回复', blocked:'删除任务未执行', unknown:'删除结果未知，请在电脑检查' }[job.state] ?? job.state;
    }
    if (job.action === 'roll') {
        return { queued:'重 Roll 已入队', claimed:'电脑正在重新 Roll', done:'电脑已完成重 Roll', blocked:'重 Roll 未执行', unknown:'重 Roll 结果未知，请在电脑检查' }[job.state] ?? job.state;
    }
    if (job.action === 'tag') {
        return {queued:'tag 已排队',claimed:'电脑正在为该楼生成 tag',done:'电脑已保存该楼 tag',no_tags:'柏宝绘已结束，未写入新 tag，可查看电脑端提示。',blocked:'没有生成 tag',unknown:'未确认 tag 已保存'}[job.state] ?? job.state;
    }
    if (job.action === 'edit') {
        return { queued:'编辑请求已入队', claimed:'电脑正在保存编辑', done:'电脑已保存楼层编辑', blocked:'编辑任务未执行', unknown:'编辑结果未知，请在电脑检查' }[job.state] ?? job.state;
    }
    return {
        queued:'消息已排队，电脑还没接单', claimed:'电脑已接单，正在生成回复',
        replied:'文字已保存，等待电脑写入配图', text_done:'文字已保存，可按楼手动生成 tag', done:'电脑已保存文字和配图',
        image_timeout:'文字已保存，暂未发现配图；图片晚到时会自动补上',
    }[job.state] ?? CODES[job.state] ?? job.state;
}

function clearTagConfirm() {
    clearTimeout(tagConfirmTimer);
    tagConfirmTimer = 0;
    tagConfirmRef = null;
}
function resetDetailConfirm() {
    clearTagConfirm();
    if (detailConfirmTimer) clearTimeout(detailConfirmTimer);
    detailConfirmTimer = 0;
    detailConfirmDelete = false;
    deleteExcerpt.hidden = true;
    deleteExcerpt.textContent = '';
}
function endDetailEdit() {
    detailEditor.hidden = true;
    detailEditor.readOnly = false;
    detailEditJob = '';
    detailEditor.value = '';
    detailEditButton.hidden = false;
    detailSaveButton.hidden = true;
    detailCancelEditButton.hidden = true;
    swipePicker.disabled = false;
}
function closeFloorDetail() {
    resetDetailConfirm();
    if (detail.open) detail.close();
    swipeLabel.hidden = true;
    swipePicker.replaceChildren();
    activeSwipe = viewingSwipe = 0;
    detailIndex = -1; detailRef = null; detailOriginal = '';
    detailView.replaceChildren();
    delete detailView.dataset.stRemoteCss;
    detailNotice.hidden = true;
    detailNotice.textContent = '';
    endDetailEdit();
    detailDeleteButton.hidden = false;
    detailDeleteButton.textContent = '删除电脑此楼';
}
function openFloorDetail(index) {
    const row = latestSnapshot[index];
    const view = [...visibleRows.values()].find((item) => item.messageId === index);
    if (!row || !view) return;
    resetDetailConfirm();
    endDetailEdit();
    detailNotice.hidden = true;
    detailNotice.textContent = '';
    detailIndex = index;
    detailRef = floorRef(latestSnapshot, index);
    detailOriginal = row.mes;
    const name = row.name || (row.is_user ? '你' : '角色');
    detailTitle.textContent = `第 ${index + 1} 楼 · ${name}`;
    detailView.replaceChildren();
    detailView.className = `nvui-remote-message-text nvui-remote-detail-text nvui-remote-message-text--${view.displayMode}`;
    detailView.dataset.stRemoteCss = view.text.dataset.stRemoteCss;
    if (view.displayMode === 'html') detailView.innerHTML = view.text.innerHTML;
    else detailView.textContent = view.text.textContent;
    activeSwipe = viewingSwipe = Number.isSafeInteger(row.swipe_id) && row.swipe_id >= 0 ? row.swipe_id : 0;
    swipePicker.replaceChildren();
    if (!row.is_user && detailRef && Array.isArray(row.swipes)) {
        for (const [i, value] of row.swipes.entries()) {
            if (typeof value !== 'string' || !value.trim()) continue;
            const option = node('option', '', i === activeSwipe ? `回复 ${i + 1}（电脑当前）` : `回复 ${i + 1}`);
            option.value = String(i);
            swipePicker.append(option);
        }
    }
    swipePicker.value = String(activeSwipe);
    swipeLabel.hidden = swipePicker.value === '' || swipePicker.options.length < 2;
    const system = !detailRef;
    detailEditButton.hidden = system;
    detailDeleteButton.hidden = system || detailRef.isUser;
    detailDeleteButton.textContent = '删除电脑此楼';
    detailRollButton.hidden = system || index !== latestSnapshot.length - 1;
    setText(detailRollButton, row.is_user ? '让电脑为此楼生成回复' : '让电脑重新生成此楼');
    update();
    if (!detail.open) detail.showModal();
}
function previewSwipe() {
    if (swipeLabel.hidden || swipePicker.disabled) return;
    clearTagConfirm();
    const i = Number(swipePicker.value);
    const row = latestSnapshot[detailIndex];
    if (!matchesFloor(latestSnapshot, detailRef, 'edit')) {
        swipePicker.value = String(viewingSwipe);
        notifyStaleDetail();
        return;
    }
    const raw = i === activeSwipe ? row.mes : row.swipes?.[i];
    if (typeof raw !== 'string') return;
    if (detailConfirmDelete) {
        resetDetailConfirm();
        setText(detailDeleteButton, '删除电脑此楼');
    }
    viewingSwipe = i;
    const rows = [...latestSnapshot];
    rows[detailIndex] = { ...row, mes: raw, swipe_id: i };
    const message = describeSnapshotMessage(rows, detailIndex, snapshotDepthMap(rows));
    const display = formattedText(message, {key:`preview:${detailIndex}:${i}`,raw}, currentGeneration);
    detailView.className = `nvui-remote-message-text nvui-remote-detail-text nvui-remote-message-text--${display.mode}`;
    detailView.dataset.stRemoteCss = display.styleScope;
    if (display.mode === 'html') detailView.innerHTML = display.html;
    else detailView.textContent = display.text;
    update();
}
function beginDetailEdit() {
    if (viewingSwipe !== activeSwipe) return;
    clearTagConfirm();
    if (!matchesFloor(latestSnapshot, detailRef, 'edit')) { notifyStaleDetail(); return; }
    detailEditor.value = detailOriginal;
    detailEditor.hidden = false;
    detailEditButton.hidden = true;
    detailSaveButton.hidden = false;
    detailCancelEditButton.hidden = false;
    update();
    detailEditor.focus();
}
function mirrorNoticeToDetail() {
    if (notice.hidden) return;
    showNotice(notice.textContent, notice.dataset.kind || 'error', true, detailNotice);
}
async function saveFloorEdit() {
    if (detailIndex < 0 || viewingSwipe !== activeSwipe) return;
    await submitRecovery('edit', detailRef, detailEditor.value);
    if (detail.open) mirrorNoticeToDetail();
}
function armDetailDelete() {
    if (detailIndex < 0 || viewingSwipe !== activeSwipe || detailDeleteButton.disabled) return;
    const blocked = recoveryBlockedReason();
    if (blocked) { showNotice(blocked, 'error', true, detailNotice); return; }
    if (!matchesFloor(latestSnapshot, detailRef, 'delete')) { notifyStaleDetail(); return; }
    if (!detailConfirmDelete) {
        detailConfirmDelete = true;
        detailDeleteButton.textContent = '再点一次确认删除此楼';
        const characters = Array.from(detailView.innerText.replace(/\s+/g, ' ').trim());
        deleteExcerpt.textContent = characters.length ? `将删除：${characters.slice(0,60).join('')}${characters.length > 60 ? '…' : ''}` : '将删除此楼（没有可显示的正文）';
        deleteExcerpt.hidden = false;
        detailConfirmTimer = setTimeout(() => { resetDetailConfirm(); detailDeleteButton.textContent = '删除电脑此楼'; }, 8000);
        return;
    }
    resetDetailConfirm();
    void submitRecovery('delete', detailRef).then((ok) => { if (ok) closeFloorDetail(); else mirrorNoticeToDetail(); });
}
async function rollFloorFromDetail() {
    if (detailIndex < 0 || viewingSwipe !== activeSwipe) return;
    if (await submitRecovery('roll', detailRef)) closeFloorDetail();
    else mirrorNoticeToDetail();
}
function tagPhoneBlocker() {
    if (observation?.tagProtocol !== TAG_PROTOCOL) return codeText('VERSION_MISMATCH');
    const status = observation?.tagStatus;
    if (status !== 'ready') return status ? codeText(status) : '请先在电脑启用接单并同步更新两端插件。';
    return recoveryBlockedReason();
}
function armTagConfirm() {
    const ref = detailRef;
    if (!detail.open || tagConfirmRef || !ref || viewingSwipe !== activeSwipe || !canTagFloor(latestSnapshot[ref.index])) return;
    const blocked = tagPhoneBlocker();
    if (blocked) { showNotice(blocked, 'error', true, detailNotice); return; }
    if (!matchesFloor(latestSnapshot, ref, 'tag')) { notifyStaleDetail(); return; }
    resetDetailConfirm();
    setText(detailDeleteButton,'删除电脑此楼');
    tagConfirmRef = ref;
    setText(detailTagQuestion,`只为第 ${ref.index + 1} 楼当前回复生成 tag，不自动出图。`);
    tagConfirmTimer = setTimeout(() => { clearTagConfirm(); update(); },20000);
    update();
    detailTagCancelButton.focus();
}
async function tagFloorFromDetail() {
    const ref = tagConfirmRef;
    if (!detail.open || !ref || ref !== detailRef || viewingSwipe !== activeSwipe) return;
    clearTagConfirm();
    // Disable subsequent gestures synchronously before the first await in submitRecovery.
    const accepted = await submitRecovery('tag', ref);
    if (!detail.open || detailRef !== ref) return;
    if (accepted) closeFloorDetail();
    else { update(); mirrorNoticeToDetail(); }
}
function notifyStaleDetail() {
    resetDetailConfirm();
    setText(detailDeleteButton, '删除电脑此楼');
    notify('LOCAL_CONTEXT_CHANGED', '这楼已移动或修改；请复制草稿后重新打开目标楼层', 'error');
    mirrorNoticeToDetail();
}
async function submitRecovery(action, ref = recoveryTarget(action)?.ref, editText = null) {
    if (mode !== 'phone') return false;
    const blocked = action === 'tag' ? tagPhoneBlocker() : recoveryBlockedReason();
    if (blocked) { notify('NOT_READY', blocked, 'error'); return false; }
    if (action === 'tag' && !canTagFloor(latestSnapshot[ref?.index])) return false;
    if (!matchesFloor(latestSnapshot, ref, action)) {
        if (detail.open) notifyStaleDetail();
        else notify('LOCAL_CONTEXT_CHANGED', '楼层已移动或修改，操作没有提交', 'error');
        update();
        return false;
    }
    if (action === 'edit' && (typeof editText !== 'string' || editText.length > 20000 || editText.includes('\0'))) {
        notify('INVALID_MESSAGE', '编辑文本超长或含非法字符', 'error');
        return false;
    }
    const pending = { action, ref, target: { ...pinned }, ...(action === 'edit' ? { text: editText } : {}),
        requestId: id(), epoch: observation.epoch, startedAt: Date.now() };
    return sendRecovery(pending, false);
}
async function queryRecovery() {
    if (!recoveryRetry || sending || mode !== 'phone' || phoneSync !== 'current' || document.hidden || navigator.onLine === false || !sameChat(recoveryRetry.target, current())) return false;
    return sendRecovery(recoveryRetry, true);
}
async function sendRecovery(pending, query) {
    recoveryRetry = pending;
    abortPhoneTick();
    sending = true; update();
    const { action, ref, target, epoch, requestId } = pending;
    try {
        let job = null;
        if (query) {
            ({ job } = await request('recovery-status', target, { requestId, epoch }));
            if (!job && (!sameChat(target, current()) || !canRetryMissing(pending, observation, latestSnapshot, Date.now()))) {
                recoveryRetry = null;
                notify('VERIFY_LOCALLY', '找不到旧回执或楼层已变化，没有补发；请在电脑核对', 'error');
                return false;
            }
        }
        if (!job) job = await request('enqueue', target, { action, ref, epoch, requestId,
            ...(action === 'edit' ? { text: pending.text } : {}) });
        observation = { ...observation, ready:false, jobs:[...(observation?.jobs ?? []).filter(j => j.id !== job.id), job] };
        recoveryRetry = null; latestError = '';
        if (query) announcedJob = '';
        announceJob(job);
        if (action === 'edit' && detail.open && detailRef === ref) {
            detailEditJob = job.id;
            settleDetailEdit(job);
        }
        return job.state !== 'unknown' && job.state !== 'blocked';
    } catch (e) {
        latestError = errorCode(e);
        if (['WORKER_OFFLINE','WORKER_BUSY','WORKER_NOT_READY','QUEUE_RESET','INVALID_MESSAGE','TEST_QUEUE_LIMIT','REQUEST_CONFLICT','VERSION_MISMATCH','TAG_PLUGIN_MISSING','TAG_PLUGIN_VERSION','TAG_PLUGIN_DISABLED','TAG_AUTO_SETTINGS'].includes(latestError)) recoveryRetry = null;
        else log('REQUEST_RETRY', requestId.slice(0,8));
        log(latestError, requestId.slice(0,8), { http:e.http });
        notify(latestError, '操作未确认，请查看电脑实际状态', 'error');
    } finally { sending = false; update(); requestTick(); }
    return false;
}
function settleDetailEdit(job) {
    if (!detailEditJob || job?.id !== detailEditJob) return;
    if (job.state === 'done') closeFloorDetail();
    else if (job.state === 'blocked' || job.state === 'unknown') {
        detailEditJob = '';
        mirrorNoticeToDetail();
    }
}
function phoneStatus(last, active) {
    if (navigator.onLine === false) return '手机离线 · 保留当前画面和草稿';
    if (phoneSync === 'stale') return '同步失败 · 保留上次画面';
    if (phoneSync !== 'current') return '正在同步回复和电脑状态…';
    if (sending) return '正在确认请求…';
    if (restoredPending) return '上次发送结果尚未确认。请先核对电脑聊天，不会自动重发。';
    if (retry || recoveryRetry) return '上一次请求尚未确认，请查询原请求';
    const presence = observation?.workerPresence;
    if (active && presence === 'expired') return last.state === 'queued'
        ? '请求仍在排队，但电脑已久未响应。请唤醒电脑并切回酒馆页面，别重复提交。'
        : '电脑已接单，但暂未返回结果。请切回电脑酒馆查看，别重复提交。';
    if (active) return last.state === 'queued' && presence === 'delayed'
        ? '消息已排队，等待电脑后台页面响应；请勿重复发送。' : jobLabel(last);
    if (presence === 'delayed' && observation.ready) return '电脑后台响应较慢，仍可发送。消息会排队等电脑接单。';
    if (presence === 'expired') return '电脑接单页已久未响应。请唤醒电脑并切回该酒馆标签页；若页面已重载，请重新开启「电脑接单」。';
    if (presence === 'other-chat') return '电脑接单绑定在另一条聊天，请打开同一条聊天后重新接单。';
    const ready = observation?.ready ? '电脑可接单，可以发送消息。' : observation?.online ?
        (deskHint(observation.workerBlocker) || '电脑在线但没有报告具体原因，请看电脑端面板，并确认两端与服务端版本一致。') :
        '等待电脑接单：请在电脑打开同一个聊天，选择「电脑接单」。';
    return last ? `${ready} · ${jobLabel(last)}` : ready;
}
const validScope = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const draftKey = scope => 'st-remote:tab-draft:' + scope;
function storeDraft(record) {
    if (!draftScope) return;
    if (record) {
        draftMemory.delete(draftScope);
        draftMemory.set(draftScope, { ...record, at:Date.now() });
        if (draftMemory.size > 24) draftMemory.delete(draftMemory.keys().next().value);
    } else draftMemory.delete(draftScope);
    try {
        const key = draftKey(draftScope);
        if (record) sessionStorage.setItem(key, JSON.stringify(draftMemory.get(draftScope)));
        else sessionStorage.removeItem(key);
    } catch {} // 浏览器禁用会话存储时仍可在当前页面正常使用。
}
function rememberDraft(text) {
    storeDraft(text ? { text:text.slice(0,4000) } : null);
}
function trackPending(payload) {
    storeDraft({ text:payload.text.slice(0,4000), pending:{ id:payload.requestId, epoch:payload.epoch } });
}
function bindDraftScope(scope) {
    if (scope === draftScope || !validScope(scope)) return;
    if (draftScope) {
        input.value = '';
        retry = null;
        recoveryRetry = null;
        closeFloorDetail();
        closePictureViewer();
        for (const view of visibleRows.values()) disposeView(view);
        visibleRows.clear();
        stream.replaceChildren();
        latestSnapshot = []; snapshotVersion = null; hasRendered = false; currentGeneration = '';
        readerContent.clear(); pendingContent = null; historicalReader = false; historyPageEnd = 0;
        displayCache.clear(); imageRatios.clear(); seen.clear();
    }
    restoredPending = null;
    draftScope = scope;
    let record = draftMemory.get(scope);
    try {
        record ??= JSON.parse(sessionStorage.getItem(draftKey(scope)) ?? 'null');
        const keys = Object.keys(sessionStorage).filter(k => k.startsWith('st-remote:tab-draft:'))
            .map(key => ({key, at:JSON.parse(sessionStorage.getItem(key) ?? 'null')?.at ?? 0}))
            .sort((a,b) => b.at - a.at);
        for (const [i,item] of keys.entries()) {
            if (i >= 24 || Date.now() - item.at > DRAFT_KEEP_MS) sessionStorage.removeItem(item.key);
        }
    } catch {}
    if (record && Date.now() - record.at <= DRAFT_KEEP_MS) {
        if (typeof record.pending?.epoch === 'string' && /^[a-f0-9]{32}$/.test(record.pending?.id ?? '')) {
            restoredPending = record.pending;
            input.value = typeof record.text === 'string' ? record.text.slice(0,4000) : '';
            return;
        }
        if (!input.value && typeof record.text === 'string') input.value = record.text.slice(0,4000);
    }
    if (input.value) rememberDraft(input.value);
}
function observedServerVersion() {
    const version = observation?.serverVersion;
    return typeof version === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version) ? version : null;
}
function update() {
    const c = ctx();
    const target = current(c);
    const same = sameChat(pinned, target);
    const names = pageNames(c, target);
    showContext(pageInfo, names);
    if (chatPane.dataset.remoteMode !== mode) chatPane.dataset.remoteMode = mode;
    const summary = ({off:'未启用', worker:'电脑接单', phone:'手机遥控'}[mode]) + ' · ' + names.card + ' / ' + names.chat;
    setText(readerSummary, summary);
    if (readerSummary.title !== summary) readerSummary.title = summary;
    newContent.hidden = mode !== 'phone' || !same || !pendingContent;
    if (same) pinnedNames = names;
    const wrongChat = mode !== 'off' && !same && !!pinnedNames;
    if (boundSection.hidden === wrongChat) boundSection.hidden = !wrongChat;
    switchButton.hidden = !(wrongChat && mode === 'phone' && target?.avatar === pinned?.avatar);
    switchButton.disabled = !canRequestChatSwitch(target);
    setText(switchButton, observation?.canSwitch ? '让电脑切到当前聊天' : '电脑接单并同步更新后可切聊');
    switchButton.title = switchButton.disabled ? '等待电脑空闲；如仍不可用，请检查草稿、生成状态和版本。' : '';
    switchProgress.hidden = !chatSwitch;
    if (chatSwitch) setText(switchProgress,chatSwitch.status);
    if (wrongChat) {
        setText(boundTitle, mode === 'worker' ? '电脑接单仍绑定在原聊天' : '手机遥控仍绑定在原聊天');
        showContext(boundInfo, pinnedNames);
    }
    setText(modeLabel, '本页模式：' + ({off:'未启用', worker:'电脑接单', phone:'手机遥控'}[mode]));
    for (const [button, role] of [[computerMode, 'worker'], [phoneMode, 'phone']]) {
        const selected = mode === role;
        const pressed = String(selected);
        if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
        const locked = !!(busy || sending || retry || recoveryRetry || chatSwitch);
        button.disabled = !selected && locked;
    }
    stopMode.hidden = mode === 'off';
    stopMode.disabled = !!(busy || sending || retry || recoveryRetry || chatSwitch);
    const reported = observedServerVersion();
    setText(versionInfo, `前端 v${VERSION}（预览版） · 服务端 ${reported ? 'v' + reported : (observation ? '未报告版本' : '尚未连接')}` +
        (reported && reported !== VERSION ? ' · 版本不同，请同步更新。' : ''));
    composer.hidden = mode !== 'phone';
    stream.hidden = mode !== 'phone' || !same;
    readerTagsTrigger.hidden = stream.hidden;
    if (stream.hidden) closeReaderTags(false);
    else {
        const prefs = readerTagPreferences;
        readerTags = effectiveReaderTags(prefs, pinned.avatar);
        const all = labelReaderTags(readerTags);
        const short = '<' + readerTags[0] + '>' + (readerTags.length > 1 ? ' +' + (readerTags.length - 1) : '');
        setText(readerTagsTrigger, '正文 ' + short);
        const title = `正文显示：${all}（${prefs.overrides.has(pinned.avatar) ? '角色专用' : '默认'}）`;
        if (readerTagsTrigger.title !== title) readerTagsTrigger.title = title;
    }
    if (stream.hidden && readerFocus.getAttribute('aria-pressed') === 'true') setReadingFocus(false);
    readerFocus.hidden = stream.hidden;
    updateHistoryNav();
    const last = observation?.jobs?.at(-1);
    const active = ['queued','claimed','replied'].includes(last?.state);
    const mismatchHint = mode === 'phone' && target?.avatar === pinned?.avatar ?
        (chatSwitch ? '切聊确认前暂不能发送或编辑。' : observation?.canSwitch ?
            (observation.ready ? '可让电脑切到当前聊天；确认前仍绑定原聊天。' : deskHint(observation.workerBlocker) || '请等电脑空闲后再切聊。') :
            '电脑仍停在原聊天；请确认接单并同步更新插件。') :
        '已切换聊天。请切回原聊天，或退出当前模式后再重新启用。';
    const localBlocker = mode === 'worker' && !busy && same ? deskBlocker(pinned) : '';
    const basis = !same ? mismatchHint : mode === 'phone' ? phoneStatus(last, active) :
        (busy ? deskHint('BUSY') : deskHint(localBlocker) ||
            (observation?.ready && !latestError ? '电脑可接单，可以用手机发送消息。' : '正在确认电脑接单状态…'));
    setText(connected, mode === 'off' ? '在电脑选「电脑接单」；在手机打开同一个聊天，选「手机遥控」。' :
        basis +
        (latestError && latestError !== 'OFFLINE' ? ' · ' + (CODES[latestError] ?? latestError) : ''));
    const fresh = phoneSync === 'current' && !document.hidden && navigator.onLine !== false;
    let tone = 'neutral';
    if (mode !== 'off') {
        const phoneWarning = mode === 'phone' && (navigator.onLine === false ||
            phoneSync === 'stale' || retry || recoveryRetry || restoredPending);
        const inProgress = mode === 'phone' ? sending || active || !fresh : busy;
        if (!same || latestError || phoneWarning) tone = 'warn';
        else if (inProgress) tone = 'info';
        else if (observation?.ready && !localBlocker) tone = 'ok';
    }
    if (connected.dataset.tone !== tone) connected.dataset.tone = tone;
    const disabled = !fresh || sending || !!recoveryRetry || !!restoredPending || !!chatSwitch || !same || !hasRendered || (retry === null && (!observation?.ready || active));
    if (submit.disabled !== disabled) submit.disabled = disabled;
    setText(submit, retry ? '查询／重试原请求' : '发送到电脑');
    input.readOnly = !!(retry || restoredPending);
    clearPending.hidden = !restoredPending || !same;
    restorePendingDraft.hidden = clearPending.hidden || !input.value;
    recoveryBar.hidden = mode !== 'phone' || !same || !recoveryRetry;
    const reason = recoveryBlockedReason();
    for (const button of [recoveryQuery, detailQuery]) {
        button.hidden = !recoveryRetry;
        setText(button,recoveryRetry?.action === 'tag' ? '查询 tag 结果（不重跑）' : '查询／重试原楼层操作');
        button.disabled = !fresh || sending || !same;
    }
    const detailRow = detailIndex < 0 ? null : latestSnapshot[detailIndex];
    const offersTag = !!detailRef && viewingSwipe === activeSwipe && !detailRow?.is_user && !detailRow?.is_system && detailEditor.hidden;
    const tagReason = !offersTag ? '' : !matchesFloor(latestSnapshot,detailRef,'tag') ? '这楼已变化，请重新打开详情。' :
        !canTagFloor(detailRow) ? '已有 tag 的楼层不会覆盖。' : tagPhoneBlocker();
    if (tagConfirmRef && (!offersTag || tagReason || tagConfirmRef !== detailRef)) clearTagConfirm();
    detailTagConfirm.hidden = !tagConfirmRef;
    detailTagButton.hidden = !offersTag || !!tagConfirmRef;
    detailTagButton.disabled = !!tagReason;
    detailTagHint.hidden = !offersTag || !!tagConfirmRef;
    setText(detailTagHint, tagReason || '只为当前楼生成 tag，不自动出图。');
    detailEditor.readOnly = !!detailEditJob || recoveryRetry?.action === 'edit';
    swipePicker.disabled = !detailEditor.hidden || !!detailEditJob || !!recoveryRetry || sending;
    for (const button of [detailEditButton, detailSaveButton, detailDeleteButton, detailRollButton])
        button.disabled = !!reason || !!detailEditJob || !!tagConfirmRef || viewingSwipe !== activeSwipe;

}
function abortPhoneTick() {
    refreshRequested = false;
    tickController?.abort();
}
function onPanelClose() {
    closeReaderTags(false);
    closePictureViewer();
    if (mode === 'phone') {
        abortPhoneTick();
        phoneSync = 'pending';
        update();
    }
    if (logFrame) { cancelAnimationFrame(logFrame); logFrame = 0; }
}
function setRole(next) {
    if (next === mode || busy || sending || retry || recoveryRetry || chatSwitch) return;
    const c = ctx();
    const target = current(c);
    if (next !== 'off' && !target) {
        log('WAIT_CONTEXT');
        connected.textContent = c.groupId ? '群聊不支持遥控，请先打开一个已保存的单人聊天。' : '请先打开一个已保存的单人聊天。';
        return;
    }
    if (mode === 'worker' && pinned) void request('worker', pinned, { tab, off:true }).catch(() => {});
    abortPhoneTick();
    revision++;
    closePictureViewer();
    pinned = next === 'off' ? null : target;
    pinnedNames = pinned ? pageNames(c, target) : null;
    mode = next;
    input.value = '';
    draftScope = '';
    restoredPending = null;
    const focusMode = roleBar.contains(document.activeElement);
    readerDetails.open = next !== 'phone';
    readerContent = new Map();
    pendingContent = null;
    historicalReader = false;
    historyPageEnd = 0;
    closeFloorDetail();
    observation = null; latestError = ''; phoneSync = 'pending'; announcedJob = '';
    recoveryRetry = null;
    for (const view of visibleRows.values()) disposeView(view);
    visibleRows.clear();
    latestSnapshot = []; hasRendered = false; snapshotVersion = null; currentGeneration = '';
    displayCache.clear(); imageRatios.clear(); seen.clear();
    if (historyFillTimer) clearTimeout(historyFillTimer);
    historyFillTimer = 0; historyFill = null;
    stream.replaceChildren();
    scrollAnchor = null; followingBottom = true;
    log(next === 'worker' ? 'WORKER_ARMED' : next === 'phone' ? 'REMOTE_OPEN' : 'DISARMED');
    // 模式和就绪状态已在顶部，不插入会暂时缩短阅读区的重复提示。
    clearTimeout(noticeTimer);
    noticeTimer = 0;
    notice.hidden = true;
    setText(notice, '');
    update();
    if (focusMode && next === 'phone') readerSummary.focus({ preventScroll:true });
    if (next !== 'off') requestTick();
}
function canRequestChatSwitch(target) {
    return mode === 'phone' && !!pinned && target?.avatar === pinned.avatar && target.chat !== pinned.chat &&
        !chatSwitch && !sending && !retry && !recoveryRetry && !restoredPending && navigator.onLine !== false &&
        observation?.canSwitch && observation?.ready && !!observation?.epoch;
}
async function startChatSwitch() {
    const destination = current();
    if (!canRequestChatSwitch(destination)) return;
    const from = {...pinned};
    const pending = {from,destination,epoch:observation.epoch,requestId:id(),at:Date.now(),known:false,
        status:'请求电脑切换到「' + pageNames(ctx(),destination).chat + '」…'};
    chatSwitch = pending;
    abortPhoneTick();
    update();
    try {
        const job = await request('enqueue',from,{action:'switch',destination,requestId:pending.requestId,epoch:pending.epoch});
        if (chatSwitch !== pending) return;
        pending.known = true;
        pending.status = jobLabel(job);
    } catch (error) {
        if (chatSwitch !== pending) return;
        const code = errorCode(error);
        if (['WORKER_OFFLINE','WORKER_BUSY','WORKER_NOT_READY','VERSION_MISMATCH','SWITCH_TARGET_UNAVAILABLE','REQUEST_CONFLICT','QUEUE_RESET','TEST_QUEUE_LIMIT'].includes(code)) {
            chatSwitch = null;
            notify(code,'切聊没有提交，仍绑定原聊天','error');
            update();
            return;
        }
        pending.status = '切聊回执未确认，正在查原请求，不会重发。';
    }
    update();
    requestTick();
}
async function checkChatSwitch() {
    const pending = chatSwitch;
    if (!pending || !panel.dialog.open || document.hidden || navigator.onLine === false) return;
    try {
        const {job} = await request('recovery-status',pending.from,{epoch:pending.epoch,requestId:pending.requestId});
        if (chatSwitch !== pending) return;
        if (job) {
            pending.known = true;
            pending.status = jobLabel(job);
            if (job.state === 'done') {
                chatSwitch = null;
                if (sameChat(pending.destination,current())) {
                    mode = 'off';
                    setRole('phone');
                    showNotice('电脑和手机已绑定到新的聊天。','success',false,notice);
                } else notify('SWITCH_DONE','手机已离开目标；回到目标聊天后重新开启手机遥控','info',true);
            } else if (job.state === 'blocked' || job.state === 'unknown') {
                chatSwitch = null;
                if (observation) observation = {...observation,ready:false};
                notify(job.reason || 'VERIFY_LOCALLY',jobLabel(job),'error');
            }
        }
    } catch (error) {
        if (chatSwitch === pending && errorCode(error) === 'QUEUE_RESET') {
            chatSwitch = null;
            if (observation) observation = {...observation,ready:false};
            notify('QUEUE_RESET','请在电脑核对当前聊天','error');
        }
    }
    if (chatSwitch === pending && Date.now() - pending.at > (pending.known ? 130000 : 22000)) {
        chatSwitch = null;
        if (observation) observation = {...observation,ready:false};
        notify('VERIFY_LOCALLY','切聊结果未知，请核对电脑；没有自动重发','error');
    }
}
async function submitMessage() {
    if (submit.disabled || mode !== 'phone' || chatSwitch) return;
    if (!sameChat(pinned, current())) { update(); return; }
    if (!retry) {
        const text = input.value.trim();
        if (!text || /^[\t ]*\//m.test(text)) { log('INVALID_MESSAGE'); notify('INVALID_MESSAGE', '请输入非空纯文本，且不要以斜杠命令开头', 'error'); return; }
        if (!observation?.epoch) { notify('WORKER_NOT_READY', '尚未取得队列状态', 'error'); return; }
        retry = { text, requestId: id(), epoch:observation.epoch, startedAt: Date.now() };
    }
    const payload = retry;
    trackPending(payload);
    abortPhoneTick();
    sending = true; update();
    try {
        if (Date.now() - payload.startedAt >= SEND_RETRY_MS) {
            retry = null;
            restoredPending = {id:payload.requestId, epoch:payload.epoch};
            notify('VERIFY_LOCALLY', '已超过原请求的补发时限，请先检查电脑聊天', 'error');
            return;
        }
        const { startedAt, ...body } = payload;
        const job = await request('enqueue', pinned, body);
        observation = { ...observation, online:true, ready:false, jobs:[...(observation?.jobs ?? []).filter(j => j.id !== job.id), job] };
        retry = null; latestError = '';
        if (job.state === 'unknown') restoredPending = {id:payload.requestId, epoch:payload.epoch};
        else if (job.state === 'blocked') rememberDraft(input.value);
        else { input.value = ''; rememberDraft(''); }
        announcedJob = '';
        announceJob(job);
    } catch (e) {
        latestError = errorCode(e);
        if (latestError === 'QUEUE_RESET') {
            retry = null;
            restoredPending = {id:payload.requestId, epoch:payload.epoch};
        } else if (['WORKER_OFFLINE','WORKER_BUSY','WORKER_NOT_READY','INVALID_MESSAGE','TEST_QUEUE_LIMIT','REQUEST_CONFLICT'].includes(latestError)) {
            retry = null;
            rememberDraft(input.value);
        } else log('REQUEST_RETRY', payload.requestId.slice(0,8));
        log(latestError, payload.requestId.slice(0,8), { http:e.http });
        notify(latestError, '请求未确认；如结果未知，请先到电脑检查', 'error');
    } finally { sending = false; update(); requestTick(); }
}
function deskBlocker(target) {
    if (mode !== 'worker' || !sameChat(target, current())) return 'INPUT_MISSING';
    if (isGenerating()) return 'GENERATING';
    if (hasPendingFileAttachment()) return 'ATTACHMENT';
    if (ctx().onlineStatus === 'no_connection') return 'MODEL_OFFLINE';
    if (document.querySelector('.mes.editing, #curEditTextarea')) return 'EDITING';
    const field = document.querySelector('#send_textarea');
    if (!field) return 'INPUT_MISSING';
    return field.value === '' ? '' : 'DRAFT';
}
function deskReady(target) { return deskBlocker(target) === ''; }
function equalRows(a,b) {
    return a.length === b.length && a.every((x,i) => b[i]?.mes === x.mes &&
        b[i]?.is_user === x.is_user && (b[i]?.swipe_id ?? 0) === (x.swipe_id ?? 0) &&
        JSON.stringify(b[i]?.extra?.bbiImage ?? null) === JSON.stringify(x.extra?.bbiImage ?? null));
}
async function runSwitch(target, job) {
    const destination = job.destination;
    let state = 'blocked', reason = 'LOCAL_CONTEXT_CHANGED';
    busy = true;
    update();
    try {
        if (!destination || destination.avatar !== target.avatar || destination.chat === target.chat ||
            !deskReady(target) || typeof ctx().openCharacterChat !== 'function') throw Error('LOCAL_CONTEXT_CHANGED');
        const before = await readChat(destination);
        if (!before.length) throw Error('SWITCH_TARGET_UNAVAILABLE');
        if (!deskReady(target)) throw Error('LOCAL_CONTEXT_CHANGED');
        state = 'unknown'; reason = 'VERIFY_LOCALLY';
        await ctx().openCharacterChat(destination.chat);
        if (!sameChat(destination,current())) throw Error('VERIFY_LOCALLY');
        const loaded = await readChat(destination);
        if (!sameChat(destination,current()) || !loaded.length || !equalRows(loaded,ctx().chat)) throw Error('VERIFY_LOCALLY');
        state = 'done'; reason = '';
    } catch (e) { reason = errorCode(e); }
    try {
        for (let i=0;;i++) {
            try { await request('finish',target,{tab,id:job.id,claim:job.claim,state,reason}); break; }
            catch (e) {
                if (i >= 2 || !['NETWORK_TIMEOUT','API_UNREACHABLE'].includes(errorCode(e))) throw e;
                await wait(350 * (i+1));
            }
        }
        if (state === 'done' && sameChat(destination,current())) {
            pinned = destination;
            pinnedNames = pageNames(ctx(),destination);
            log('SWITCH_DONE',job.id.slice(0,8));
        } else log(reason,job.id.slice(0,8));
    } catch (e) { log(errorCode(e),job.id.slice(0,8)); }
    finally { busy = false; }
}
async function runJob(target, job) {
    if (job.action === 'switch') return runSwitch(target,job);
    const short = job.id.slice(0,8);
    let state = 'blocked';
    let failureReason = '';
    const finish = async (state, reason = '') => {
        for (let i=0;;i++) {
            try { return await request('finish', target, { tab, id:job.id, claim:job.claim, state, ...(reason ? { reason } : {}) }); }
            catch(e) {
                if (i>=2 || !['NETWORK_TIMEOUT','API_UNREACHABLE'].includes(errorCode(e))) throw e;
                await wait(400 * (i+1));
            }
        }
    };
    busy = true;
    update();
    let beat = false;
    const lease = setInterval(async () => {
        if (beat || !sameChat(target,current())) return;
        beat = true;
        try { await request('worker',target,{tab,take:false,tagProtocol:TAG_PROTOCOL,tagStatus:manualTagStatus(ctx())}); }
        catch(e) { once(`lease:${short}:${errorCode(e)}`,errorCode(e),short); }
        finally { beat = false; }
    },4000);
    try {
        const baseline = await readChat(target);
        if (!deskReady(target)) throw Error('LOCAL_CONTEXT_CHANGED');
        if (!equalRows(baseline, ctx().chat)) throw Error('SNAPSHOT_MISMATCH');
        if (job.action === 'tag') {
            const ref = job.ref;
            const validate = () => {
                if (!deskReady(target) || !matchesFloor(ctx().chat,ref,'tag')) throw Error('LOCAL_CONTEXT_CHANGED');
                const status = manualTagStatus(ctx());
                if (status !== 'ready') throw Error(status);
                if (!canTagFloor(ctx().chat[ref.index])) throw Error('TAG_ALREADY_EXISTS');
            };
            if (!matchesFloor(baseline,ref,'tag') || !canTagFloor(baseline[ref.index])) throw Error('TAG_ALREADY_EXISTS');
            const operation = await invokeNativeTag({
                doc: document, index: ref.index, key:JSON.stringify([target,ref]), validate, wait,
                onCommit:() => { state = 'unknown'; log('TAG_START',short); },
            });
            failureReason = 'TAG_NOT_OBSERVED';
            const deadline = Date.now() + 90_000;
            let settledAt = 0;
            try {
                while (sameChat(target,current()) && Date.now() < deadline) {
                    const latest = await readChat(target);
                    if (!sameChat(target,current())) break;
                    if (savedTagOn(latest,ref)) {
                        state = 'done'; failureReason = ''; log('TAG_SAVED',short); break;
                    }
                    if (!matchesFloor(latest,ref,'tag')) { failureReason = 'LOCAL_CONTEXT_CHANGED'; break; }
                    if (operation.settled()) {
                        settledAt ||= Date.now();
                        // Re-read after a grace interval so a delayed save is not
                        // mistaken for a confirmed no-write result.
                        if (Date.now() - settledAt >= 2800) {
                            state = 'no_tags'; failureReason = ''; log('TAG_NO_CHANGE',short); break;
                        }
                    } else settledAt = 0;
                    await wait(1500);
                }
            } finally {
                operation.dispose(state === 'done' || state === 'no_tags');
            }
        } else if (job.action === 'delete' || job.action === 'roll' || job.action === 'edit') {
            const ref = job.ref;
            const row = ref ? baseline[ref.index] : null;
            if (!matchesFloor(baseline, ref, job.action) || !matchesFloor(ctx().chat, ref, job.action)) {
                throw Error('LOCAL_CONTEXT_CHANGED');
            }
            const c = ctx();
            state = 'unknown';
            log('RECOVERY_START', short);
            if (job.action === 'delete') {
                if (typeof c.deleteMessage !== 'function') throw Error('LOCAL_CONTEXT_CHANGED');
                await c.deleteMessage(ref.index);
                for (let i = 0; i < 8; i++) {
                    const latest = await readChat(target);
                    if (!latest.some(item => item.send_date === ref.sendDate)) {
                        state = 'done'; log('RECOVERY_DELETE_DONE', short); break;
                    }
                    await wait(300);
                }
                if (state !== 'done') failureReason = 'DELETE_NOT_OBSERVED';
            } else if (job.action === 'roll') {
                if (typeof c.generate !== 'function') throw Error('LOCAL_CONTEXT_CHANGED');
                const beforeLength = baseline.length;
                const beforeSwipe = row.swipe_id ?? 0;
                const beforeText = cleanText(row.mes);
                await c.generate('regenerate');
                for (let i = 0; i < 8; i++) {
                    const latest = await readChat(target);
                    const last = latest.at(-1);
                    const changed = last && !last.is_user && !last.is_system && cleanText(last.mes) && (
                        latest.length > beforeLength || (last.swipe_id ?? 0) !== beforeSwipe ||
                        last.send_date !== row.send_date || cleanText(last.mes) !== beforeText
                    );
                    if (changed) { state = 'done'; log('RECOVERY_ROLL_DONE', short); break; }
                    await wait(400);
                }
                if (state !== 'done') failureReason = 'ROLL_NO_REPLY_DETAIL';
            } else {
                if (typeof job.text !== 'string' || job.text.length > 20000 || job.text.includes('\0')) throw Error('INVALID_MESSAGE');
                const editButton = document.querySelector(`.mes[mesid="${ref.index}"] .mes_edit`);
                if (!editButton) throw Error('LOCAL_CONTEXT_CHANGED');
                editButton.click();
                let editor = null;
                for (let i = 0; i < 10 && !editor; i++) {
                    await wait(100);
                    if (!sameChat(target, current()) || !matchesFloor(ctx().chat, ref, 'edit')) throw Error('LOCAL_CONTEXT_CHANGED');
                    editor = document.querySelector(`.mes[mesid="${ref.index}"] #curEditTextarea`);
                }
                if (!editor) throw Error('LOCAL_CONTEXT_CHANGED');
                editor.value = job.text;
                editor.dispatchEvent(new Event('input', { bubbles:true }));
                const confirmButton = document.querySelector(`.mes[mesid="${ref.index}"] .mes_edit_done`);
                if (!confirmButton) throw Error('LOCAL_CONTEXT_CHANGED');
                confirmButton.click();
                for (let i = 0; i < 10; i++) {
                    const latest = await readChat(target);
                    if (latest[ref.index]?.send_date === ref.sendDate && latest[ref.index]?.mes === job.text) { state = 'done'; log('RECOVERY_EDIT_DONE', short); break; }
                    await wait(300);
                }
                if (state !== 'done') failureReason = 'EDIT_NOT_OBSERVED';
            }
        } else {
            // 原生入口直接读取输入框；仅接受纯文本，避免把手机输入解析成斜杠命令。
            if (typeof job.text !== 'string' || /^[\t ]*\//m.test(job.text.trim())) throw Error('INVALID_MESSAGE');
            const field = document.querySelector('#send_textarea');
            field.value = job.text;
            state = 'unknown';
            log('SEND_START', short);
            try { await sendTextareaMessage(); }
            finally { if (field.value === job.text) field.value = ''; }
            let replyIndex = -1, replyKey = null;
            for (let i=0; i<4 && sameChat(target,current()); i++) {
                const latest = await readChat(target);
                if (hasNewReply(baseline, latest)) {
                    replyIndex = latest.findIndex((m,i) => i > baseline.length && !m.is_user && !m.is_system && cleanText(m.mes));
                    const row = latest[replyIndex];
                    replyKey = [cleanText(row.mes), row.swipe_id ?? 0, row.send_date];
                    await finish('replied');
                    state = manualTagStatus(ctx()) === 'ready' ? 'text_done' : 'image_timeout';
                    log('REPLY_SAVED',short);
                    break;
                }
                await wait(800);
            }
            if (replyKey && state !== 'text_done') {
                const deadline = Date.now() + 120000;
                while (Date.now() < deadline && sameChat(target,current())) {
                    const row = (await readChat(target))[replyIndex];
                    if (!row || JSON.stringify([cleanText(row.mes), row.swipe_id ?? 0, row.send_date]) !== JSON.stringify(replyKey)) {
                        state = 'unknown'; break;
                    }
                    if (imagePaths(row,location.origin).length) {
                        state = 'done'; log('IMAGE_SAVED',short); break;
                    }
                    await wait(2200);
                }
            }
        }
    } catch (e) { failureReason = errorCode(e); log(failureReason, short, { http:e.http }); }
    try { await finish(state, failureReason); }
    catch (e) { log(errorCode(e), short, { http:e.http }); }
    finally { clearInterval(lease); busy = false; }
}

let readerContent = new Map(), pendingContent = null, historicalReader = false, historyPageEnd = 0;
function updateHistoryNav() {
    const pages = [...visibleRows.values()];
    const first = pages[0]?.messageId ?? 0;
    const end = (pages.at(-1)?.messageId ?? -1) + 1;
    historyBar.hidden = stream.hidden || latestSnapshot.length <= MAX_ROWS || !end;
    earlier.disabled = first === 0;
    later.hidden = latest.hidden = !historicalReader;
    setText(historyRange, end ? `第 ${first+1}–${end} 楼 / 共 ${latestSnapshot.length} 楼` : '');
}
function browseHistory(direction) {
    if (!hasRendered || mode !== 'phone' || !sameChat(pinned,current())) return;
    const first = visibleRows.values().next().value?.messageId ?? 0;
    const newest = Math.max(0, latestSnapshot.length - MAX_ROWS);
    const index = direction < 0 ? Math.max(0, first - MAX_ROWS) :
        direction > 0 ? Math.min(newest, historyPageEnd || first + MAX_ROWS) : newest;
    if (direction < 0 && first === 0) return;
    clearTimeout(historyFillTimer);
    historyFillTimer = 0;
    historyFill = null;
    historicalReader = index < newest;
    historyPageEnd = historicalReader ? (direction < 0 ? first : index + MAX_ROWS) : 0;
    pendingContent = null;
    newContent.hidden = true;
    showRows(latestSnapshot, currentGeneration, {start:index, end:historyPageEnd || index + MAX_ROWS, jump:true});
    stream.scrollTop = direction < 0 || !historicalReader ? stream.scrollHeight : 0;
    followingBottom = !historicalReader;
    scrollAnchor = captureAnchor();
    updateHistoryNav();
}
function jumpToNewContent() {
    if (!pendingContent || mode !== 'phone' || !sameChat(pinned, current())) return;
    const item = pendingContent;
    pendingContent = null;
    newContent.hidden = true;
    if (item.kind === 'reply' || item.kind === 'latest') {
        if (historicalReader || item.kind === 'latest') {
            historicalReader = false;
            historyPageEnd = 0;
            showRows(latestSnapshot, currentGeneration, {jump:true});
        }
        stream.scrollTop = stream.scrollHeight;
        followingBottom = true;
    } else {
        let view = visibleRows.get(item.key);
        if (!view && Number.isInteger(item.index)) {
            showRows(latestSnapshot, currentGeneration, {start:item.index, end:item.index + MAX_ROWS, jump:true});
            view = visibleRows.get(item.key);
            if (item.index + MAX_ROWS < latestSnapshot.length) {
                historicalReader = true;
                historyPageEnd = item.index + MAX_ROWS;
                pendingContent = {kind:'latest', key:[...readerContent.keys()].at(-1)};
                setText(newContent, '回到最新 ↓');
                newContent.hidden = false;
            }
        }
        const target = view?.pictures.get(item.path) ?? view?.section;
        if (target) {
            const frame = stream.getBoundingClientRect();
            stream.scrollTop += target.getBoundingClientRect().top - frame.top;
            followingBottom = !historicalReader && isNearBottom();
        }
    }
    scrollAnchor = captureAnchor();
}
function isNearBottom() {
    return stream.scrollHeight - stream.clientHeight - stream.scrollTop < BOTTOM_GAP;
}
function captureAnchor() {
    const frame = stream.getBoundingClientRect();
    for (const view of visibleRows.values()) {
        if (!view.section.isConnected) continue;
        const rect = view.section.getBoundingClientRect();
        if (rect.bottom > frame.top + 1 && rect.top < frame.bottom - 1) return { key: view.key, offset: rect.top - frame.top };
    }
    return null;
}
function restoreAnchor(anchor) {
    if (!anchor) return;
    const view = visibleRows.get(anchor.key);
    if (!view?.section.isConnected) return;
    const frame = stream.getBoundingClientRect();
    const delta = view.section.getBoundingClientRect().top - frame.top - anchor.offset;
    if (Math.abs(delta) > 0.5) stream.scrollTop += delta;
}
function syncReaderViewport() {
    if (!panel.dialog.open || !window.visualViewport) return;
    const { height, offsetTop, scale } = window.visualViewport;
    const zoomed = Math.abs(scale - 1) > 0.01;
    for (const surface of [panel.dialog, readerTagsDialog]) {
        if (zoomed) {
            surface.style.removeProperty('--remote-visual-height');
            surface.style.removeProperty('--remote-visual-top');
        } else {
            surface.style.setProperty('--remote-visual-height', `${height}px`);
            surface.style.setProperty('--remote-visual-top', `${offsetTop}px`);
        }
    }
    readerTagsDialog.classList.toggle('is-keyboard-constrained', !zoomed && height < window.innerHeight - 80);
}
window.visualViewport?.addEventListener('resize', syncReaderViewport);
window.visualViewport?.addEventListener('scroll', syncReaderViewport);
function setReadingFocus(active) {
    const anchor = stream.hidden ? null : captureAnchor();
    const follow = followingBottom && !historicalReader;
    chatPane.classList.toggle('is-reading-focus', active);
    readerFocus.setAttribute('aria-pressed', String(active));
    setText(readerFocus, active ? '退出专注' : '专注阅读');
    if (active) readerDetails.open = false;
    if (!stream.hidden) {
        if (follow) stream.scrollTop = stream.scrollHeight;
        else restoreAnchor(anchor);
        scrollAnchor = captureAnchor();
    }
}
function settleAfterLayout() {
    if (settleRaf) return;
    settleRaf = requestAnimationFrame(() => {
        settleRaf = 0;
        if (!hasRendered || stream.hidden) return;
        if (followingBottom) stream.scrollTop = stream.scrollHeight;
        else if (scrollAnchor) restoreAnchor(scrollAnchor);
        scrollAnchor = captureAnchor();
    });
}
const pictureObserver = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            pictureObserver.unobserve(entry.target);
            entry.target.__stRemoteStart?.();
        }
    }, { root: stream, rootMargin: '320px 0px', threshold: 0.01 })
    : null;
function flushPictureObservers() {
    if (!pictureObserver || pictureObserveFrame || !pendingPictureObservation.size) return;
    pictureObserveFrame = requestAnimationFrame(() => {
        pictureObserveFrame = 0;
        const pending = [...pendingPictureObservation];
        pendingPictureObservation.clear();
        for (const wrapper of pending) {
            if (wrapper.isConnected && !wrapper.__stRemoteDisposed) pictureObserver.observe(wrapper);
        }
    });
}
stream.addEventListener('scroll', () => {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        followingBottom = !historicalReader && isNearBottom();
        if (followingBottom && !historicalReader && pendingContent?.kind === 'reply') {
            pendingContent = null;
            newContent.hidden = true;
        }
        scrollAnchor = captureAnchor();
    });
}, { passive: true });

function closePictureViewer() {
    if (pictureViewer?.open) pictureViewer.close();
}
function openPictureViewer(src) {
    if (mode !== 'phone' || !panel.dialog.open || !sameChat(pinned, current())) return;
    if (!pictureViewer) {
        const viewer = node('dialog', 'nvui-remote-lightbox');
        viewer.setAttribute('aria-label','全屏配图');
        const image = node('img','nvui-remote-lightbox-image');
        image.alt = '柏宝绘配图';
        const hint = node('p', 'nvui-remote-lightbox-hint');
        hint.setAttribute('role','status');
        const close = btn('关闭大图', closePictureViewer);
        close.classList.add('nvui-remote-lightbox-close');
        image.addEventListener('error', () => setText(hint, viewer.open ? '大图未加载，请关闭后在原图卡重新加载。' : ''));
        image.addEventListener('load', () => setText(hint, ''));
        viewer.addEventListener('click', event => { if (event.target === viewer) closePictureViewer(); });
        viewer.addEventListener('close', () => { if (!viewer.open) { image.removeAttribute('src'); setText(hint, ''); } });
        viewer.append(image, hint, close);
        document.body.append(viewer);
        pictureViewer = viewer;
    }
    if (pictureViewer.open) return;
    pictureViewer.showModal();
    pictureViewer.querySelector('img').src = src;
}

function createPicture(path, rowKey, newlySeen, eager) {
    const wrapper = node('div','nvui-remote-picture');
    const frameEl = node('button','nvui-remote-picture-frame');
    frameEl.type = 'button';
    frameEl.setAttribute('aria-label', '全屏查看图片');
    frameEl.disabled = true;
    const knownRatio = imageRatios.get(path);
    if (knownRatio) wrapper.style.setProperty('--st-remote-ratio', String(knownRatio));
    const img = node('img','nvui-remote-image');
    img.alt = '柏宝绘生成图片';
    img.loading = eager ? 'eager' : 'lazy';
    img.decoding = 'async';
    img.fetchPriority = eager ? 'high' : 'low';
    const hint = node('small','nvui-remote-picture-state');
    hint.setAttribute('role','status');
    const retryButton = btn('重新加载图片',() => { attempt = 0; load(true); });
    frameEl.addEventListener('click', event => {
        event.stopPropagation();
        if (img.naturalWidth > 0) openPictureViewer(img.currentSrc || img.src);
    });
    retryButton.addEventListener('click', event => event.stopPropagation());
    retryButton.hidden = true;
    let attempt = 0, disposed = false, retryTimer = null, started = false;
    function load(bust = false) {
        if (disposed) return;
        retryButton.hidden = true;
        frameEl.disabled = true;
        hint.textContent = '手机正在加载已保存的图片…';
        const url = new URL(path, location.origin);
        if (bust) url.searchParams.set('stRemoteRetry',String(Date.now()));
        img.src = url.href;
    }
    function start() {
        if (started || disposed) return;
        started = true;
        pendingPictureObservation.delete(wrapper);
        pictureObserver?.unobserve(wrapper);
        load();
    }
    img.addEventListener('load', () => {
        if (disposed) return;
        hint.textContent = '';
        retryButton.hidden = true;
        frameEl.disabled = !img.naturalWidth;
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
            const ratio = Math.max(0.25, Math.min(4, img.naturalWidth / img.naturalHeight));
            imageRatios.set(path, ratio);
            if (imageRatios.size > 200) imageRatios.delete(imageRatios.keys().next().value);
            wrapper.style.setProperty('--st-remote-ratio', String(ratio));
        }
        if (newlySeen) viewOnce(`img:${rowKey}:${path}`,'IMAGE_VISIBLE');
        settleAfterLayout();
    });
    img.addEventListener('error', () => {
        if (disposed) return;
        if (attempt < 2) {
            const next = ++attempt;
            hint.textContent = '配图已保存，手机加载失败，正在重试…';
            if (newlySeen) viewOnce(`retry:${rowKey}:${path}:${next}`,'IMAGE_RETRY');
            retryTimer = setTimeout(() => { retryTimer = null; if (wrapper.isConnected && !disposed && attempt === next) load(true); },1500 * next);
            return;
        }
        hint.textContent = '配图已保存，但手机加载失败。可只重载图片，不会重新生成。';
        retryButton.hidden = false;
        log('IMAGE_ERROR','',{ scope:'phone_view' });
        settleAfterLayout();
    });
    wrapper.dispose = () => {
        if (disposed) return;
        disposed = true;
        wrapper.__stRemoteDisposed = true;
        pendingPictureObservation.delete(wrapper);
        pictureObserver?.unobserve(wrapper);
        if (retryTimer) clearTimeout(retryTimer);
        img.removeAttribute('src');
    };
    wrapper.__stRemoteStart = start;
    frameEl.append(img);
    wrapper.append(frameEl,hint,retryButton);
    if (eager) start();
    else if (pictureObserver) pendingPictureObservation.add(wrapper);
    else start();
    return wrapper;
}

function displayFilter(raw, message) {
    const filtered = getRegexedString(hideImageTagPrompt(raw), message.placement, {
        characterOverride: message.name,
        isMarkdown: true,
        depth: message.depth ?? undefined,
    });
    return typeof filtered === 'string' ? hideDocumentSources(hideImageTagPrompt(unwrapReaderTags(filtered, message.readerTags)), message) : filtered;
}
function displayGeneration() {
    try {
        const scripts = getRegexScripts({ allowedOnly: true }).map((script) => ({
            id: script.id,
            findRegex: script.findRegex,
            replaceString: script.replaceString,
            trimStrings: script.trimStrings,
            placement: script.placement,
            disabled: script.disabled,
            markdownOnly: script.markdownOnly,
            promptOnly: script.promptOnly,
            substituteRegex: script.substituteRegex,
            minDepth: script.minDepth,
            maxDepth: script.maxDepth,
        }));
        displayNeedsDepth = scripts.some((script) =>
            !script.disabled && !script.promptOnly &&
            (script.minDepth !== null && script.minDepth !== undefined && script.minDepth >= -1 ||
                script.maxDepth !== null && script.maxDepth !== undefined && script.maxDepth >= 0));
        const c = ctx();
        const p = c.powerUserSettings ?? {};
        return digest({
            scripts,
            readerTags,
            chatId: c.getCurrentChatId?.() ?? c.chatId ?? '',
            characterId: c.characterId ?? null,
            name1: c.name1 ?? '',
            name2: c.name2 ?? '',
            regexEnabled: !(c.extensionSettings?.disabledExtensions ?? []).includes('regex'),
            settings: [
                p.auto_fix_generated_markdown,
                p.encode_tags,
                p.allow_name2_display,
                p.user_prompt_bias,
                p.show_user_prompt_bias,
            ],
        });
    } catch {
        displayNeedsDepth = false;
        return 'display-settings-unavailable:' + readerTags.join(',');
    }
}
function depthAwareMessage(message) {
    return displayNeedsDepth ? message : { ...message, depth: null };
}
function formattedText(message, entry, generation) {
    const signature = displaySignature(entry.raw, depthAwareMessage(message), generation);
    const hit = displayCache.get(entry.key);
    if (hit?.signature === signature) return { signature, ...hit.result };
    const styleScope = hit?.result.styleScope ?? String(++displayScopeSequence);
    const scope = !message.isUser && !message.isSystem ? readerTags : null;
    const projected = scope ? projectReaderText(entry.raw, scope) : entry.raw;
    const scopedMessage = scope ? { ...message, readerTags: scope } : message;
    const result = {
        ...(projected === null ? { mode:'text', text:`这楼没有完整的 ${labelReaderTags(scope)} 标签。点顶部「正文」可更换标签。`, degraded:false, blocked:false } :
            renderDisplayMessage(projected, scopedMessage, {
            format: (raw) => formatSnapshotMessage(raw, scopedMessage, ctx(), styleScope),
            filterOnly: displayFilter,
            sanitize: (html) => sanitizeSnapshotHtml(html, ctx(), styleScope),
        })),
        styleScope,
    };
    displayCache.set(entry.key, { signature, result });
    if (result.degraded) {
        const code = result.blocked ? 'DISPLAY_BLOCKED' : 'DISPLAY_FALLBACK';
        once(`display:${generation}:${entry.key}:${code}`, code, '', { scope: 'phone_view' });
    }
    return { signature, ...result };
}
function disposeView(view) {
    for (const picture of view.pictures.values()) picture.dispose?.();
    view.pictures.clear();
}

function runHistoryFill() {
    historyFillTimer = 0;
    const state = historyFill;
    if (!state || state.revision !== revision || mode !== 'phone') return;
    const chunkStart = Math.max(state.defaultStart, state.nextStart - HISTORY_CHUNK);
    const chunkEnd = state.nextStart;
    state.nextStart = chunkStart;
    showRows(state.rows, state.generation, { fill: true, start: chunkStart, end: chunkEnd });
    if (state.nextStart > state.defaultStart) {
        historyFillTimer = setTimeout(runHistoryFill, 0);
    } else {
        historyFill = null;
    }
}
// Snapshots are immutable here. Progressive history renders and display-only
// updates reuse the prepared keys/depths and image paths without re-walking history.
const preparedSnapshots = new WeakMap();
const pathsByRow = new WeakMap();
const EMPTY_ROW_PICTURES = {meta:false, paths:[]};
function preparedSnapshot(rows) {
    const cached = preparedSnapshots.get(rows);
    if (cached) return cached;
    const counts = new Map();
    const depths = snapshotDepthMap(rows);
    const decorated = rows.map((m, index) => {
        // 仅作 DOM 元素复用；不要用这个键决定任务身份或写回聊天。
        const base = JSON.stringify([m.is_user === true,m.send_date ?? null,m.name ?? '',m.send_date ? null : index]);
        const occurrence = counts.get(base) ?? 0;
        counts.set(base, occurrence+1);
        return { row:m, messageId:index, key:`${base}:${occurrence}` };
    });
    const prepared = {depths, decorated};
    preparedSnapshots.set(rows, prepared);
    return prepared;
}
function rowPictures(row, previous) {
    const cached = pathsByRow.get(row);
    if (cached) return cached;
    if (!row.extra?.bbiImage) return EMPTY_ROW_PICTURES;
    const swipe = row.swipe_id ?? 0;
    // Only the selected swipe contributes to imagePaths. Keep exact comparisons
    // (no hash collision), including raw prompt-tag text and fetched metadata.
    const bucket = JSON.stringify(row.extra.bbiImage[String(swipe)] ?? null);
    const record = previous?.raw === row.mes && previous.swipe === swipe && previous.bucket === bucket
        ? previous : {meta:true, raw:row.mes, swipe, bucket, paths:imagePaths(row, location.origin)};
    pathsByRow.set(row, record);
    return record;
}
function showRows(rows, generation = displayGeneration(), options = {}) {
    if (!options.fill && historyFillTimer) {
        clearTimeout(historyFillTimer);
        historyFillTimer = 0;
        historyFill = null;
    }
    latestSnapshot = rows;
    const {depths, decorated} = preparedSnapshot(rows);
    const initial = !hasRendered;
    const nearBottom = initial || (!historicalReader && (options.fill ? followingBottom : isNearBottom()));
    const anchor = !nearBottom ? captureAnchor() : null;
    if (!options.fill && !options.jump) {
        const content = new Map();
        let reply = null, picture = null;
        // Compare whole snapshots, including older floors outside the mounted window.
        for (const [index, item] of decorated.entries()) {
            const old = readerContent.get(item.key);
            const pictures = rowPictures(item.row, old?.pictures);
            const {paths} = pictures;
            content.set(item.key, {index, paths, pictures});
            if (!initial && !nearBottom && !old && !item.row.is_user && index >= readerContent.size) reply = {kind:'reply', key:item.key};
            if (!initial && !nearBottom && old) {
                const path = paths.find(path => !old.paths.includes(path));
                if (path) picture = {kind:'image', key:item.key, path, index};
            }
        }
        if (pendingContent && !content.has(pendingContent.key)) pendingContent = null;
        if (pendingContent?.kind === 'image') {
            const item = content.get(pendingContent.key);
            if (!item.paths.includes(pendingContent.path)) pendingContent = null;
            else pendingContent.index = item.index;
        }
        pendingContent = reply || picture || pendingContent || (historicalReader ? {kind:'latest', key:decorated.at(-1)?.key} : null);
        readerContent = content;
        if (pendingContent) setText(newContent, pendingContent.kind === 'image' ? '有新图片 ↓' : pendingContent.kind === 'reply' ? '有新回复 ↓' : '回到最新 ↓');
        newContent.hidden = !pendingContent;
    }
    const defaultStart = Math.max(0, rows.length - MAX_ROWS);
    const progressive = initial && !options.fill && rows.length > FIRST_ROWS;
    let start = options.start ?? (progressive ? rows.length - FIRST_ROWS : defaultStart);
    if (!initial && !options.fill && !options.jump && !nearBottom) {
        const oldFirst = visibleRows.keys().next().value;
        const preserved = oldFirst ? decorated.findIndex((item) => item.key === oldFirst) : -1;
        if (preserved >= 0) start = Math.min(defaultStart, preserved);
    }
    // 留在旧区间时不因新消息越挂越多；点提示或「回到最新」再跳转。
    if (!nearBottom && !options.fill && !options.jump && start < defaultStart && !historicalReader) {
        historicalReader = true;
        historyPageEnd = start + MAX_ROWS;
    }
    const end = Math.min(rows.length, options.end ?? (historicalReader ? Math.min(start + MAX_ROWS, Math.max(start + 1,historyPageEnd)) : rows.length));
    const next = new Map();
    for (const entry of decorated.slice(start, end)) {
        const m = entry.row;
        const message = describeSnapshotMessage(rows, entry.messageId, depths);
        const name = message.name;
        const user = message.isUser;
        const display = formattedText(message, { key:entry.key, raw:m.mes }, generation);
        const prev = visibleRows.get(entry.key);
        const view = prev ?? { key:entry.key, section:node('article','nvui-remote-message'), title:node('strong', 'nvui-remote-floor-author'), text:node('div','nvui-remote-message-text'), pictures:new Map() };
        view.messageId = entry.messageId;
        const speaker = user ? 'user' : message.isNarrator ? 'narrator' : 'reply';
        if (view.section.dataset.speaker !== speaker) view.section.dataset.speaker = speaker;
        if (!prev) {
            const menu = btn('⋯', () => openFloorDetail(view.messageId));
            menu.classList.add('nvui-remote-floor-menu');
            menu.setAttribute('aria-label', '楼层操作');
            menu.setAttribute('aria-haspopup', 'dialog');
            const heading = node('div', 'nvui-remote-floor-heading');
            heading.append(view.title, menu);
            view.section.append(heading, view.text);
        }
        if (view.title.textContent !== name) view.title.textContent = name;
        if (view.displaySignature !== display.signature || view.displayMode !== display.mode) {
            view.text.classList.toggle('nvui-remote-message-text--html', display.mode === 'html');
            view.text.classList.toggle('nvui-remote-message-text--text', display.mode === 'text');
            view.text.dataset.stRemoteCss = display.styleScope;
            if (display.mode === 'html') view.text.innerHTML = display.html;
            else view.text.textContent = display.text;
            view.displaySignature = display.signature;
            view.displayMode = display.mode;
            if (!initial && !options.fill && !user && (display.html || display.text)) viewOnce(`t:${entry.key}`,'TEXT_VISIBLE');
        }
        const pictures = rowPictures(m, readerContent.get(entry.key)?.pictures);
        if (view.pictureRecord !== pictures) {
            const {paths} = pictures;
            if (!initial && !options.fill && pictures.meta && !paths.length) viewOnce(`x:${entry.key}`,'BBI_UNMATCHED');
            const nextPaths = new Set(paths);
            for (const [path,pic] of view.pictures) {
                if (!nextPaths.has(path)) { pic.dispose?.(); pic.remove(); view.pictures.delete(path); }
            }
            let cursor = view.text.nextElementSibling;
            for (const path of paths) {
                let pic = view.pictures.get(path);
                if (!pic) {
                    const eager = !options.fill && (initial ? entry.messageId >= rows.length - 2 : nearBottom);
                    pic = createPicture(path, entry.key, !initial && !options.fill, eager);
                    view.pictures.set(path, pic);
                }
                if (pic !== cursor) view.section.insertBefore(pic,cursor);
                cursor = pic.nextElementSibling;
            }
            view.pictureRecord = pictures;
        }
        next.set(entry.key, view);
    }
    if (options.fill) {
        const ordered = new Map();
        for (const item of decorated.slice(start)) {
            const view = next.get(item.key) ?? visibleRows.get(item.key);
            if (view) ordered.set(item.key, view);
        }
        next.clear();
        for (const [key, view] of ordered) next.set(key, view);
    }
    for (const [key,view] of visibleRows) {
        if (!next.has(key)) { disposeView(view); view.section.remove(); }
    }
    let cursor = stream.firstElementChild;
    for (const view of next.values()) {
        if (view.section !== cursor) stream.insertBefore(view.section,cursor);
        cursor = view.section.nextElementSibling;
    }
    visibleRows = next;
    hasRendered = true;
    if (nearBottom) {
        stream.scrollTop = stream.scrollHeight;
        followingBottom = true;
    } else {
        followingBottom = false;
        restoreAnchor(anchor);
    }
    scrollAnchor = captureAnchor();
    updateHistoryNav();
    if (initial) log('SNAPSHOT_OK');
    for (const key of displayCache.keys()) if (!next.has(key)) displayCache.delete(key);
    if (progressive && start > defaultStart) {
        historyFill = { rows, generation, defaultStart, nextStart: start, revision };
        historyFillTimer = setTimeout(runHistoryFill, 0);
    }
    flushPictureObservers();
}

async function tick() {
    if (tickRunning || mode === 'off') return;
    if (mode === 'phone' && chatSwitch) {
        tickRunning = true;
        try { await checkChatSwitch(); }
        finally {
            tickRunning = false;
            update();
            if (refreshRequested) { refreshRequested = false; setTimeout(() => void tick(),0); }
        }
        return;
    }
    if (!sameChat(pinned, current())) {
        const bound = pinned;
        if (mode === 'phone' && current()?.avatar === bound?.avatar && panel.dialog.open && !document.hidden && navigator.onLine !== false) {
            tickRunning = true;
            const g = revision;
            try {
                const state = await request('observe',bound);
                if (g === revision && !sameChat(bound,current()) && !chatSwitch) observation = state;
            } catch {
                if (g === revision && observation && !chatSwitch) observation = {...observation,ready:false};
            } finally {
                tickRunning = false;
                if (refreshRequested) { refreshRequested = false; setTimeout(() => void tick(),0); }
            }
        }
        if (mode === 'phone') phoneSync = 'pending';
        once(`switch:${revision}`,'WAIT_CONTEXT');
        update();
        return;
    }
    if (mode === 'phone') {
        if (document.hidden || !panel.dialog.open || sending) return;
        if (navigator.onLine === false) {
            if (latestError !== 'OFFLINE') {
                latestError = 'OFFLINE';
                log('OFFLINE','',{ scope:'phone_view' });
                update();
            }
            return;
        }
    }
    tickRunning = true;
    const g = revision, target = pinned;
    const controller = new AbortController();
    tickController = controller;
    try {
        if (mode === 'worker') {
            const blocker = deskBlocker(target);
            const { job } = await request('worker', target, { tab, take:!blocker, blocker, recoveryProtocol: RECOVERY_PROTOCOL, switchProtocol: SWITCH_PROTOCOL,
                tagProtocol: TAG_PROTOCOL, tagStatus: manualTagStatus(ctx()) });
            if (job) await runJob(target, job);
            if (g === revision) observation = await request('observe', pinned ?? target);
        } else {
            const data = await request('observe', target, {}, controller.signal);
            if (g !== revision || controller.signal.aborted || mode !== 'phone' || !sameChat(target, current())) return;
            if (!data.epoch) throw Error('VERSION_MISMATCH');
            bindDraftScope(data.draftScope);
            bindReaderPrefs(data.readerScope);
            let reset = false;
            if (((retry && retry.epoch !== data.epoch) || (recoveryRetry && recoveryRetry.epoch !== data.epoch) || (observation?.epoch && observation.epoch !== data.epoch)) && !sending) {
                if (retry) restoredPending = {id:retry.requestId, epoch:retry.epoch};
                retry = null; recoveryRetry = null; detailEditJob = ''; log('QUEUE_RESET'); reset = true;
                showNotice(codeText('QUEUE_RESET'), 'error', true, notice);
            }
            observation = data;
            // A response may be lost after enqueue. Observe the exact original ID;
            // an absent ID is not proof of failure and must never trigger a replay.
            const pendingId = retry?.requestId ?? restoredPending?.id;
            const pendingEpoch = retry?.epoch ?? restoredPending?.epoch;
            const receipt = pendingId && pendingEpoch === data.epoch && data.jobs?.find(job => job.id === pendingId && job.action === 'send');
            if (receipt) {
                retry = null;
                if (receipt.state === 'unknown') restoredPending = {id:pendingId, epoch:pendingEpoch};
                else {
                    restoredPending = null;
                    if (receipt.state !== 'blocked') input.value = '';
                    rememberDraft(input.value);
                }
                announceJob(receipt);
            } else if (!reset) announceJob(data.jobs?.at(-1));
            if (detailEditJob) settleDetailEdit(data.jobs?.find(job => job.id === detailEditJob));
            const nextGeneration = displayGeneration();
            const needSnapshot = !hasRendered || !data.chatVersion || data.chatVersion !== snapshotVersion;
            const needReformat = nextGeneration !== currentGeneration;
            if (needSnapshot) {
                const snapshot = await readChat(target, controller.signal);
                if (g !== revision || controller.signal.aborted || mode !== 'phone' || !sameChat(target, current())) return;
                snapshotVersion = data.chatVersion ?? null;
                showRows(snapshot, nextGeneration);
                currentGeneration = nextGeneration;
            } else if (needReformat) {
                showRows(latestSnapshot, nextGeneration);
                currentGeneration = nextGeneration;
            }
            phoneSync = 'current';
            if (reset) { latestError = 'QUEUE_RESET'; return; }
        }
        if (g === revision) latestError = '';
    } catch (e) {
        if (e?.aborted || controller.signal.aborted) return;
        const code = errorCode(e);
        if (g === revision && mode === 'phone') phoneSync = 'stale';
        if (g === revision && latestError !== code) {
            latestError = code; log(code,'',{ http:e.http });
            notify(code, '手机暂时无法取得电脑画面，保留上次有效内容', 'error');
        }
    } finally {
        if (tickController === controller) tickController = null;
        tickRunning = false;
        update();
        if (refreshRequested) {
            refreshRequested = false;
            setTimeout(() => void tick(), 0);
        }
    }
}
function requestTick() {
    if (tickRunning) { refreshRequested = true; return; }
    void tick();
}
function resumePhone() {
    if (mode !== 'phone' || document.hidden || !panel.dialog.open) return;
    // Invalidate cached readiness immediately, before accepting another tap.
    phoneSync = 'pending';
    abortPhoneTick();
    update();
    requestTick();
}
update();
const { eventSource, eventTypes } = ctx();
if (eventTypes?.CHAT_CHANGED) eventSource?.on?.(eventTypes.CHAT_CHANGED, () => {
    if (mode === 'phone' && !sameChat(pinned, current())) {
        closePictureViewer();
        abortPhoneTick();
        phoneSync = 'pending';
    }
    if (mode === 'worker' && sameChat(pinned, current())) requestTick();
    if (panel.dialog.open) update();
});
setInterval(() => void tick(), 2200);
function resumeWorker() {
    if (mode === 'worker' && !document.hidden && navigator.onLine !== false) requestTick();
}
document.addEventListener('visibilitychange', () => {
    if (mode === 'worker') { resumeWorker(); return; }
    if (mode !== 'phone') return;
    if (document.hidden) {
        abortPhoneTick();
        phoneSync = 'pending';
        update();
        return;
    }
    resumePhone();
});
window.addEventListener('pageshow', event => {
    if (event.persisted) { resumeWorker(); resumePhone(); }
});
window.addEventListener('focus', resumeWorker);
window.addEventListener('offline', () => {
    if (mode !== 'phone') return;
    abortPhoneTick();
    phoneSync = 'pending';
    if (latestError !== 'OFFLINE') { latestError = 'OFFLINE'; log('OFFLINE','',{ scope:'phone_view' }); }
    showNotice(codeText('OFFLINE'), 'error', true, notice);
    update();
});
window.addEventListener('online', () => {
    if (mode === 'worker') { resumeWorker(); return; }
    if (mode !== 'phone') return;
    if (['OFFLINE','API_UNREACHABLE','NETWORK_TIMEOUT'].includes(latestError)) latestError = '';
    log('ONLINE','',{ scope:'phone_view' });
    showNotice(codeText('ONLINE'), 'info', false, notice);
    resumePhone();
});
