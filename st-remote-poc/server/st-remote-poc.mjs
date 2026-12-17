import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const info = {
    id: 'st-remote-poc', name: 'st-remote',
    description: '酒馆遥控任务队列，不写聊天文件、不代发模型请求。',
};

const VERSION = '0.1.22';
const SWITCH_PROTOCOL = 1;
const TAG_PROTOCOL = 2;
const TAG_STATUS = new Set(['ready','TAG_PLUGIN_MISSING','TAG_PLUGIN_VERSION','TAG_PLUGIN_DISABLED','TAG_AUTO_SETTINGS']);
const WORKER_BLOCKERS = new Set(['GENERATING','ATTACHMENT','MODEL_OFFLINE','EDITING','DRAFT','INPUT_MISSING']);
const ID = /^[a-f0-9]{32}$/;
const KEEP_MS = 30 * 60_000;
// Browsers can check background-tab timers only once per minute. Keep a
// bounded claim window, but tell the phone when the page has stopped polling normally.
const HEARTBEAT_FRESH_MS = 12_000;
const HEARTBEAT_MS = 75_000;
const QUEUE_MS = 120_000;
const CLAIM_MS = 10 * 60_000;

function targetKey(target) {
    const good = (s) => typeof s === 'string' && s.trim() && s.length <= 250 && !/[\x00-\x1f\x7f]/.test(s);
    if (!target || !good(target.avatar) || !good(target.chat)) return null;
    return JSON.stringify([target.avatar, target.chat]);
}
function chatVersion(target, user) {
    const chats = user?.directories?.chats;
    if (typeof chats !== 'string' || !chats) return null;
    const dirName = String(target.avatar).replace(/\.png$/i, '');
    const chatName = String(target.chat);
    const badName = /[<>:"/\\|?*\x00-\x1f\x7f]/;
    if (!dirName || dirName === '.' || dirName === '..' || badName.test(dirName) || badName.test(chatName)) return null;
    try {
        const root = path.resolve(chats);
        const dir = path.resolve(root, dirName);
        const file = path.resolve(dir, `${chatName}.jsonl`);
        if (!dir.startsWith(root + path.sep) || !file.startsWith(dir + path.sep)) return null;
        const stat = fs.statSync(file);
        if (!stat.isFile()) return null;
        return `v1:${stat.size}:${Math.trunc(stat.mtimeMs)}:${Math.trunc(stat.ctimeMs)}`;
    } catch {
        return null;
    }
}
const RECOVERY_PROTOCOL = 2;
const ACTIONS = new Set(['send', 'delete', 'roll', 'edit', 'switch', 'tag']);
function savedSwitchDestination(source, destination, user) {
    if (!targetKey(destination) || source.avatar !== destination.avatar || source.chat === destination.chat ||
        !chatVersion(destination, user)) return null;
    try {
        const root = fs.realpathSync(user.directories.chats);
        const file = path.join(root, destination.avatar.replace(/\.png$/i,''), destination.chat + '.jsonl');
        if (fs.realpathSync(file) !== file) return null;
    } catch { return null; }
    return {avatar:destination.avatar, chat:destination.chat};
}
function recoveryRef(ref) {
    if (!ref || typeof ref !== 'object' || !Number.isInteger(ref.index) || ref.index < 0 || ref.index > 1000000) return null;
    if (typeof ref.sendDate !== 'string' || !ref.sendDate.trim() || ref.sendDate.length > 200) return null;
    if (!Number.isInteger(ref.swipeId) || ref.swipeId < 0 || ref.swipeId > 10000) return null;
    if (typeof ref.isUser !== 'boolean' || !/^[0-9a-f]{14}$/.test(ref.contentVersion ?? '')) return null;
    return { index: ref.index, sendDate: ref.sendDate, swipeId: ref.swipeId, isUser: ref.isUser, contentVersion: ref.contentVersion };
}
const safe = ({ id, action, state, created, updated, reason, steps }) => ({ id, action, state, created, updated, reason, steps });

export function makeRouter(router, now = Date.now) {
    const users = new Map();
    const epoch = randomUUID();
    const route = (fn) => (req, res) => {
        res.set('Cache-Control', 'no-store');
        const handle = req.user?.profile?.handle;
        if (!handle) return res.status(401).json({ error: 'LOGIN_REQUIRED' });
        const t = now();
        for (const [key, value] of users) if (t - value.last > KEEP_MS) users.delete(key);
        if (!users.has(handle)) users.set(handle, { jobs: new Map(), worker: null, last: t });
        const u = users.get(handle);
        u.last = t;
        for (const [id, job] of u.jobs) {
            if (t - job.updated > KEEP_MS) u.jobs.delete(id);
            else if (job.state === 'queued' && t - job.created >= QUEUE_MS) mark(job, 'blocked', 'QUEUE_EXPIRED', t);
            else if (['claimed', 'replied'].includes(job.state) && t - job.updated >= (job.action === 'switch' ? 90_000 : CLAIM_MS)) mark(job, 'unknown', 'RECEIPT_TIMEOUT', t);
        }
        const body = req.body ?? {};
        const key = targetKey(body.target);
        if (!key) return res.status(400).json({ error: 'UNSUPPORTED_CHAT' });
        return fn({ u, body, key, t, res, user: req.user });
    };
    function mark(job, state, reason, t) {
        Object.assign(job, { state, updated: t, reason });
        if (state !== 'queued') delete job.text;
        job.steps.push({ state, time: t, reason });
    }
    const live = (u, t) => u.worker && t - u.worker.time < HEARTBEAT_MS;
    const active = (u) => [...u.jobs.values()].find(j => ['queued', 'claimed', 'replied'].includes(j.state));

    router.post('/observe', route(({ u, body, key, t, res, user }) => {
        const jobs = [...u.jobs.values()].filter(j => j.key === key).slice(-12).map(safe);
        const online = !!(live(u,t) && u.worker.key === key);
        const age = u.worker ? t - u.worker.time : Infinity;
        const workerPresence = online ? (age < HEARTBEAT_FRESH_MS ? 'fresh' : 'delayed')
            : live(u,t) ? 'other-chat' : u.worker?.key === key ? 'expired' : 'absent';
        const running = online && active(u);
        const tagStatus = online ? u.worker.tagStatus : null;
        const workerBlocker = online ? (running ? 'BUSY' : u.worker.blocker) : '';
        // Browser session draft namespace; no draft contents are sent to the server.
        const draftScope = createHash('sha256').update(JSON.stringify(['st-remote-draft-v1', user.profile.handle, key])).digest('hex');
        const readerScope = createHash('sha256').update(JSON.stringify(['st-remote-reader-local-v1', user.profile.handle])).digest('hex');
        return res.json({ epoch, serverVersion:VERSION, recoveryProtocol: RECOVERY_PROTOCOL, online, workerPresence, draftScope, readerScope,
            tagProtocol: TAG_PROTOCOL, tagStatus, ready: online && u.worker.ready && !running, canSwitch:online && u.worker.switchProtocol === SWITCH_PROTOCOL, workerBlocker, jobs, chatVersion: chatVersion(body.target, user) });
    }));
    router.post('/recovery-status', route(({ u, body, key, res }) => {
        if (body.epoch !== epoch) return res.status(409).json({ error: 'QUEUE_RESET' });
        if (!ID.test(body.requestId ?? '')) return res.status(400).json({ error: 'INVALID_MESSAGE' });
        const job = u.jobs.get(body.requestId);
        if (!job) return res.json({ job: null });
        if (job.key !== key || job.action === 'send') return res.status(409).json({ error: 'REQUEST_CONFLICT' });
        return res.json({ job: safe(job) });
    }));
    router.post('/enqueue', route(({ u, body, key, t, res, user }) => {
        if (body.epoch !== epoch) return res.status(409).json({ error: 'QUEUE_RESET' });
        const { requestId, text } = body;
        const action = body.action ?? 'send';
        if (!ID.test(requestId ?? '') || !ACTIONS.has(action)) return res.status(400).json({ error: 'INVALID_MESSAGE' });
        let ref = null, destination = null;
        if (action === 'switch') {
            destination = savedSwitchDestination(body.target, body.destination, user);
            if (!destination) return res.status(400).json({ error: 'SWITCH_TARGET_UNAVAILABLE' });
        } else if (action === 'send') {
            if (typeof text !== 'string' || !text.trim() || text.length > 4000 || /^[\t ]*\//m.test(text.trim()) || text.includes('\0'))
                return res.status(400).json({ error: 'INVALID_MESSAGE' });
        } else {
            ref = recoveryRef(body.ref);
            if (!ref || (action === 'tag' && ref.isUser)) return res.status(400).json({ error: 'INVALID_MESSAGE' });
            if (action === 'edit' && (typeof text !== 'string' || text.length > 20000 || text.includes('\0')))
                return res.status(400).json({ error: 'INVALID_MESSAGE' });
        }
        const prev = u.jobs.get(requestId);
        if (prev) return prev.key === key && prev.action === action &&
            (action !== 'switch' || targetKey(prev.destination) === targetKey(destination)) &&
            (action !== 'tag' || JSON.stringify(prev.ref) === JSON.stringify(ref))
            ? res.json(safe(prev)) : res.status(409).json({ error: 'REQUEST_CONFLICT' });
        if (!live(u, t) || u.worker.key !== key) return res.status(409).json({ error: 'WORKER_OFFLINE' });
        if (active(u)) return res.status(409).json({ error: 'WORKER_BUSY' });
        if (!u.worker.ready) return res.status(409).json({ error: 'WORKER_NOT_READY' });
        if (action === 'switch' && u.worker.switchProtocol !== SWITCH_PROTOCOL)
            return res.status(409).json({error:'VERSION_MISMATCH'});
        if (action === 'tag' && u.worker.tagStatus !== 'ready')
            return res.status(409).json({error:u.worker.tagStatus || 'VERSION_MISMATCH'});
        if (u.jobs.size >= 80) return res.status(429).json({ error: 'TEST_QUEUE_LIMIT' });
        const job = { id: requestId, key, action, ...(ref ? { ref } : {}), ...(destination ? { destination } : {}), ...(action === 'send' || action === 'edit' ? { text } : {}), state: 'queued', created: t, updated: t, reason: '', steps: [{ state: 'queued', time: t, reason: '' }] };
        u.jobs.set(job.id, job);
        return res.json(safe(job));
    }));
    router.post('/worker', route(({ u, body, key, t, res, user }) => {
        if (!ID.test(body.tab ?? '')) return res.status(400).json({ error: 'INVALID_WORKER' });
        if (body.off === true) {
            if (u.worker?.tab === body.tab) u.worker = null;
            return res.json({ ok: true });
        }
        const job = active(u);
        // An executing request can outlast an interrupted heartbeat; never replace
        // its desktop owner while the request is active. observe() still reports
        // the real presence expiry, and cleanup eventually marks the job unknown.
        const activeOwner = job && ['claimed','replied'].includes(job.state) ? job.worker : null;
        if ((activeOwner && activeOwner !== body.tab) || (live(u,t) && u.worker?.tab !== body.tab))
            return res.status(409).json({ error: 'ANOTHER_WORKER' });
        const ready = body.take === true;
        const blocker = !ready && WORKER_BLOCKERS.has(body.blocker) ? body.blocker : '';
        const tagStatus = body.tagProtocol === TAG_PROTOCOL && TAG_STATUS.has(body.tagStatus) ? body.tagStatus : null;
        u.worker = { key, tab: body.tab, time: t, ready, blocker, switchProtocol:body.switchProtocol, tagStatus };
        if (!ready && blocker && job?.action === 'switch' && job.key === key && job.state === 'queued') {
            mark(job,'blocked','SWITCH_WORKER_CHANGED',t);
            return res.json({job:null});
        }
        if (!ready || job?.key !== key || job?.state !== 'queued') return res.json({ job: null });
        if (job.action === 'switch' && !savedSwitchDestination(body.target, job.destination, user)) {
            mark(job, 'blocked', 'SWITCH_TARGET_UNAVAILABLE', t);
            return res.json({job:null});
        }
        if (job.action === 'switch' ? body.switchProtocol !== SWITCH_PROTOCOL : job.action !== 'send' && body.recoveryProtocol !== RECOVERY_PROTOCOL) {
            mark(job, 'blocked', 'VERSION_MISMATCH', t);
            return res.json({ job: null });
        }
        if (job.action === 'tag' && tagStatus !== 'ready') {
            mark(job, 'blocked', tagStatus || 'VERSION_MISMATCH', t);
            return res.json({job:null});
        }
        const text = job.text;
        job.worker = body.tab;
        job.claim = randomUUID();
        mark(job, 'claimed', '', t);
        return res.json({ job: { id: job.id, claim: job.claim, action: job.action, ...(job.action === 'send' || job.action === 'edit' ? { text } : {}), ...(job.ref ? { ref: job.ref } : {}), ...(job.action === 'switch' ? {destination:job.destination} : {}) } });
    }));
    router.post('/finish', route(({ u, body, key, t, res, user }) => {
        const job = u.jobs.get(body.id);
        if (!job || job.key !== key || job.worker !== body.tab || job.claim !== body.claim)
            return res.status(409).json({ error: 'CLAIM_UNAVAILABLE' });
        const transitions = job.action === 'send'
            ? { claimed: ['replied','blocked','unknown'], replied: ['done','text_done','image_timeout','unknown'] }
            : { claimed: ['done','blocked','unknown', ...(job.action === 'tag' ? ['no_tags'] : [])] };
        if (job.state === body.state) return res.json(safe(job));
        const reasons = {
            replied: 'REPLY_SAVED', blocked: 'LOCAL_CONTEXT_CHANGED', unknown: 'VERIFY_LOCALLY',
            done: job.action === 'delete' ? 'MESSAGE_DELETED' : job.action === 'roll' ? 'ROLL_FINISHED' : job.action === 'edit' ? 'EDIT_SAVED' : job.action === 'switch' ? 'SWITCH_DONE' : job.action === 'tag' ? 'TAG_SAVED' : 'IMAGE_SAVED',
            text_done: 'REPLY_SAVED_MANUAL', no_tags: 'TAG_NO_CHANGE',
            image_timeout: 'IMAGE_NOT_OBSERVED',
        };
        if (!transitions[job.state]?.includes(body.state)) return res.status(409).json({ error: 'INVALID_RESULT' });
        const customReason = ['blocked', 'unknown'].includes(body.state) &&
            typeof body.reason === 'string' && /^[A-Z0-9_]{3,45}$/.test(body.reason);
        if (job.action === 'switch' && body.state === 'done') {
            if (u.worker?.tab !== body.tab || u.worker.key !== key)
                return res.status(409).json({error:'CLAIM_UNAVAILABLE'});
            if (!savedSwitchDestination(body.target,job.destination,user)) {
                mark(job,'unknown','SWITCH_TARGET_UNAVAILABLE',t);
                return res.status(409).json({error:'SWITCH_TARGET_UNAVAILABLE'});
            }
            u.worker = {...u.worker, key:targetKey(job.destination), ready:false, time:t};
        }
        mark(job, body.state, customReason ? body.reason : reasons[body.state], t);
        return res.json(safe(job));
    }));
    return router;
}
export function init(router) { makeRouter(router); }
