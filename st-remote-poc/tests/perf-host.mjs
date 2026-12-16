import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { makeRouter } from '../server/st-remote-poc.mjs';

const port = Number(process.env.ST_REMOTE_PERF_PORT || 18977);
const extensionRoot = path.resolve(process.env.ST_REMOTE_EXT_ROOT || path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../extension'));
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'st-remote-perf-'));
const chatsRoot = path.join(tempRoot, 'chats');
const imageRoot = path.join(tempRoot, 'images');
fs.mkdirSync(path.join(chatsRoot, 'perf'), { recursive: true });
fs.mkdirSync(imageRoot, { recursive: true });
const chatFile = path.join(chatsRoot, 'perf', '长期聊天.jsonl');
const target = { avatar: 'perf.png', chat: '长期聊天' };

function crc32(data) {
    let c = ~0;
    for (const b of data) {
        c ^= b;
        for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
}
function chunk(type, data) {
    const name = Buffer.from(type);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    name.copy(out, 4);
    data.copy(out, 8);
    out.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
    return out;
}
function makePng(width, height, seed) {
    const stride = width * 3 + 1;
    const raw = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y++) {
        const off = y * stride;
        raw[off] = 0;
        for (let x = 0; x < width; x++) {
            const p = off + 1 + x * 3;
            raw[p] = (x * 3 + seed * 37 + (y >> 2)) & 255;
            raw[p + 1] = (y * 2 + seed * 73 + ((x * y) >> 9)) & 255;
            raw[p + 2] = ((x ^ y) + seed * 19) & 255;
        }
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    return Buffer.concat([
        Buffer.from('89504e470d0a1a0a', 'hex'),
        chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(raw, { level: 4 })),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

const imageCount = 36;
for (let i = 0; i < imageCount; i++) {
    fs.writeFileSync(path.join(imageRoot, `fixture_${String(i).padStart(2, '0')}.png`), makePng(600, 900, i + 1));
}
fs.writeFileSync(path.join(imageRoot, 'late_01.png'), makePng(600, 900, 91));
fs.writeFileSync(path.join(imageRoot, 'old_late_0.png'), makePng(600, 900, 71));
fs.writeFileSync(path.join(imageRoot, 'old_late_1.png'), makePng(600, 900, 72));

const longParagraph = '风从窗缝里穿过，桌面上的纸页轻轻翻动。她把方才的对话记在页边，停了一瞬，又继续向前走。'.repeat(42);
const chat = [{ chat_metadata: { fixture: 'st-remote-long-multimage-v1' }, user_name: '测试用户', character_name: '测试角色' }];
let imageIndex = 0;
function addPair(turn) {
    chat.push({ name: '测试用户', is_user: true, mes: `第 ${turn} 轮用户消息：请继续这一段故事。`, send_date: `u${turn}` });
    const tags = [0, 1].map(() => {
        const slot = imageIndex++ % imageCount;
        return `<bbi_image>fixture scene ${slot}</bbi_image>`;
    });
    const mes = `<content>## 第 ${turn} 轮回复\n\n**正文加粗** 与普通文本。\n\n<secret_note>隐藏的内部备注 ${turn}</secret_note>\n\n${longParagraph}\n\n- 列表项一\n- 列表项二</content>\n\n${tags.join('\n\n')}`;
    const buckets = {};
    tags.forEach((tag, slotSeq) => {
        const slot = (imageIndex - tags.length + slotSeq) % imageCount;
        buckets[`fixture_${slotSeq}`] = [{ status: 'ready', path: `/user/images/fixture_${String(slot).padStart(2, '0')}.png`, prompt: tag, createdAt: 1, slotSeq }];
    });
    const extra = { bbiImage: { 0: buckets } };
    chat.push({ name: '测试角色', is_user: false, swipe_id: 0, mes, send_date: `a${turn}`, ...(extra ? { extra } : {}) });
}
for (let turn = 1; turn <= 64; turn++) addPair(turn);
// 可见尾部 30 条中共有 30 张图；更早楼层的图片元数据仍会进入整包传输。
function persist() {
    fs.writeFileSync(chatFile, chat.map((row) => JSON.stringify(row)).join('\n') + '\n');
}
persist();

const routes = new Map();
makeRouter({ post: (p, cb) => routes.set('/api/plugins/st-remote-poc' + p, cb) });
const stubScript = String.raw`
export const getChat=async()=> (await (await fetch('/api/chats/get',{method:'POST'})).json()).slice(1);
let busy=false;
export const isGenerating=()=>busy;
export async function sendTextareaMessage() {}
export const substituteParams=(s)=>s;
export const systemUserName='SillyTavern System';
function esc(s){return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
export const converter={makeHtml(mes){
 const paras=String(mes).split(/\n{2,}/).map(p=>{
  let x=esc(p).replace(/^##\s+(.+)$/m,'<h2>$1</h2>').replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>').replace(/^- (.+)$/gm,'<li>$1</li>');
  return x.includes('<h2>')||x.includes('<li>')?x:'<p>'+x.replace(/\n/g,'<br>')+'</p>';
 });
 return paras.join('');
}};
`;
const stubEngine = String.raw`
export const regex_placement={USER_INPUT:1,AI_OUTPUT:2,SLASH_COMMAND:3};
export function getRegexedString(s){
 return String(s).replace(/<bbi_image\b[^>]*>[\s\S]*?<\/bbi_image\s*>/gi,'').replace(/<secret_note\b[^>]*>[\s\S]*?<\/secret_note\s*>/gi,'');
}
export function getRegexScripts(){return [];}
`;
const utilStub = String.raw`
export const canUseNegativeLookbehind=()=>true;
export const escapeHtml=(s)=>String(s);
export const escapeRegex=(s)=>String(s);
`;

function sendJson(res, value) {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(value));
}
const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    let raw = '';
    for await (const part of req) raw += part;
    const body = raw ? JSON.parse(raw) : {};
    if (url.pathname === '/__control/append-reply') {
        const n = Number(body.n) || 1;
        chat.push({ name: '测试用户', is_user: true, mes: `性能追加第 ${n} 轮`, send_date: `late-u${n}` });
        chat.push({
            name: '测试角色', is_user: false, swipe_id: 0, send_date: `late-a${n}`,
            mes: `<content>## 性能追加回复 ${n}\n\n**已过滤的正文** 到达了。<secret_note>不应显示</secret_note>\n\n${longParagraph}</content>`,
        });
        persist();
        return sendJson(res, { ok: true, count: chat.length });
    }
    if (url.pathname === '/__control/add-image') {
        const row = [...chat].reverse().find((m) => /^late-a\d+$/.test(m.send_date || ''));
        if (!row) { res.statusCode = 404; return res.end(); }
        const pathName = '/user/images/late_01.png';
        const tag = `<bbi_image>late image ${row.send_date}</bbi_image>`;
        row.mes += `\n\n${tag}`;
        row.extra = { bbiImage: { 0: { late: [{ status: 'ready', path: pathName, prompt: tag, createdAt: Date.now(), slotSeq: 0 }] } } };
        persist();
        return sendJson(res, { ok: true });
    }
    if (url.pathname === '/__control/count') return sendJson(res, { count: chat.length, messages: chat.length - 1 });
    if (url.pathname === '/__control/remove-old-image') {
        const row = chat.find((m) => m.send_date === 'a60');
        if (row) delete row.extra;
        persist();
        return sendJson(res, { ok: !!row });
    }
    if (url.pathname === '/__control/add-old-image') {
        const row = chat.find((m) => m.send_date === 'a60');
        if (!row) { res.statusCode = 404; return res.end(); }
        const tags = row.mes.match(/<bbi_image\b[^>]*>[\s\S]*?<\/bbi_image\s*>/gi) || [];
        const buckets = {};
        tags.forEach((tag, slotSeq) => {
            buckets[`old_late_${slotSeq}`] = [{ status: 'ready', path: `/user/images/old_late_${slotSeq}.png`, prompt: tag, createdAt: Date.now(), slotSeq }];
        });
        row.extra = { bbiImage: { 0: buckets } };
        persist();
        return sendJson(res, { ok: true, tags: tags.length });
    }
    if (url.pathname === '/api/chats/get') return sendJson(res, chat);
    if (routes.has(url.pathname)) {
        res.set = (...args) => res.setHeader(...args);
        res.status = (code) => { res.statusCode = code; return res; };
        res.json = (value) => sendJson(res, value);
        return routes.get(url.pathname)({
            user: { profile: { handle: 'perf-tester' }, directories: { chats: chatsRoot } },
            body,
        }, res);
    }
    if (url.pathname === '/') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.end(`<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/ext/style.css"></head><body><div id="extensions_settings2"></div><textarea id="send_textarea"></textarea><script type="module">
import {getChat} from '/script.js';
let rows=await getChat();
window.SillyTavern={getContext:()=>({characters:[{avatar:'perf.png'}],characterId:0,chatId:'长期聊天',chat:rows,onlineStatus:'okay',getCurrentChatId:()=>'长期聊天',getRequestHeaders:()=>({'Content-Type':'application/json'})})};
await import('/ext/index.js');</script></body></html>`);
    }
    if (url.pathname === '/script.js') { res.setHeader('Content-Type', 'text/javascript'); return res.end(stubScript); }
    if (url.pathname === '/lib.js') { res.setHeader('Content-Type', 'text/javascript'); return res.end('export const DOMPurify={sanitize:(s)=>s};'); }
    if (url.pathname === '/scripts/chats.js') { res.setHeader('Content-Type', 'text/javascript'); return res.end('export const hasPendingFileAttachment=()=>false; export const encodeStyleTags=(s)=>s; export const decodeStyleTags=(s)=>s;'); }
    if (url.pathname === '/scripts/slash-commands.js') { res.setHeader('Content-Type', 'text/javascript'); return res.end("export const COMMENT_NAME_DEFAULT='Note';"); }
    if (url.pathname === '/scripts/power-user.js') { res.setHeader('Content-Type', 'text/javascript'); return res.end('export const fixMarkdown=(s)=>s;'); }
    if (url.pathname === '/scripts/utils.js') { res.setHeader('Content-Type', 'text/javascript'); return res.end(utilStub); }
    if (url.pathname === '/scripts/extensions/regex/engine.js') { res.setHeader('Content-Type', 'text/javascript'); return res.end(stubEngine); }
    if (url.pathname.startsWith('/user/images/') && /^[a-z0-9_-]+\.png$/.test(path.basename(url.pathname))) {
        const file = path.join(imageRoot, path.basename(url.pathname));
        if (!fs.existsSync(file)) { res.statusCode = 404; return res.end(); }
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'private, max-age=3600');
        return res.end(fs.readFileSync(file));
    }
    if (url.pathname.startsWith('/ext/') && !url.pathname.includes('..')) {
        const file = path.join(extensionRoot, url.pathname.slice(5));
        if (fs.existsSync(file) && fs.statSync(file).isFile()) {
            res.setHeader('Content-Type', file.endsWith('.css') ? 'text/css' : 'text/javascript');
            return res.end(fs.readFileSync(file));
        }
    }
    res.statusCode = 404;
    res.end();
});
server.listen(port, '127.0.0.1', () => console.log(JSON.stringify({ ready: true, port, extensionRoot, chatFile })));
