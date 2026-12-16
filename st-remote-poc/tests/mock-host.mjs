import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {makeRouter} from '../server/st-remote-poc.mjs';
const routes = new Map();
let clockOffset = 0;
makeRouter({post:(p,cb)=>routes.set('/api/plugins/st-remote-poc'+p,cb)}, () => Date.now() + clockOffset);
const story = (text) => '<content>' + text + '</content>';
const initial = {mes:story('测试开场'),name:'测试角色',is_user:false,send_date:'start'};
const chat=[initial];
const chatsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'st-remote-mock-'));
fs.mkdirSync(path.join(chatsRoot, 'poc'), {recursive:true});
const other = [{mes:story('第二条聊天的开场'),name:'测试角色',is_user:false,send_date:'other-start'}];
const savedChats = new Map([['测试',chat],['第二条聊天',other]]);
const persist = (title='测试') => fs.writeFileSync(path.join(chatsRoot,'poc',title+'.jsonl'),
 [{chat_metadata:{}},...savedChats.get(title)].map(row=>JSON.stringify(row)).join('\n')+'\n');
persist(); persist('第二条聊天');
const html=`<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/ext/style.css"></head>
<body><div id="chat"></div><div id="extensions_settings2"></div><textarea id="send_textarea"></textarea><script type="module">
import {getChat} from '/script.js';
let rows = await getChat(); let tab = new URLSearchParams(location.search).get('mode');
const nativeChat=document.querySelector('#chat');
function renderNativeChat(){
 nativeChat.replaceChildren();
 rows.forEach((row,index)=>{
  const el=document.createElement('div'); el.className='mes'; el.setAttribute('mesid',String(index));
  const edit=document.createElement('button'); edit.className='mes_edit'; edit.textContent='edit';
  edit.addEventListener('click',()=>{const ta=document.createElement('textarea');ta.id='curEditTextarea';ta.value=rows[index].mes;el.append(ta);});
  const done=document.createElement('button'); done.className='mes_edit_done'; done.textContent='done';
  done.addEventListener('click',async()=>{const ta=el.querySelector('#curEditTextarea');await fetch('/test/edit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({index,text:ta.value})});await refreshRows();});
  el.append(edit,done); nativeChat.append(el);
 });
}
const refreshRows=async()=>{ rows=await getChat(); renderNativeChat(); };
const deleteMessage=async(index)=>{
 await fetch('/test/delete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({index})});
 await refreshRows();
};
const generate=async(type)=>{
 await fetch('/test/roll',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type})});
 await refreshRows();
};
const localEvents = new EventTarget();
const eventTypes = { CHAT_CHANGED:'chat_changed' };
const eventSource = { on:(name,fn)=>localEvents.addEventListener(name,fn) };
window.__mockChatChanged = () => localEvents.dispatchEvent(new Event(eventTypes.CHAT_CHANGED));
const openCharacterChat=async title=>{
    window.__mockSwitchCount = (window.__mockSwitchCount || 0) + 1;
    window.__mockChatTitle=title;
    await refreshRows();
    window.__mockChatChanged();
};
window.__mockPickChat=title=>{window.__mockChatTitle=title;window.__mockChatChanged();};
window.SillyTavern={getContext:()=>({characters:[{avatar:'poc.png',name:'<测试角色卡>'}],characterId:0,chatId:window.__mockChatTitle ?? '测试',chat:rows,onlineStatus:'okay',eventTypes,eventSource,getCurrentChatId:()=> window.__mockChatTitle ?? '测试',openCharacterChat,deleteMessage,generate,getRequestHeaders:()=>({'Content-Type':'application/json'})})};
window.__mockRefresh=refreshRows;
renderNativeChat();
await import('/ext/index.js');
</script></body></html>`;
const formatter=String.raw`
export const substituteParams=(value)=>value;
export const systemUserName='SillyTavern System';
function escapeDisplay(value){return String(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
export const converter={makeHtml(mes){return '<p>'+escapeDisplay(String(mes).trim()).replace(/\n/g,'<br>')+'</p>';}};
`;
const code=formatter+`
export const getChat=async()=> (await (await fetch('/api/chats/get',{method:'POST',body:JSON.stringify({file_name:window.__mockChatTitle ?? '测试'})})).json()).slice(1);
let busy=false;
export const isGenerating=()=>busy;
export async function sendTextareaMessage() {
 const field=document.querySelector('#send_textarea');
 const value=field.value; field.value=''; busy=true;
 try {
  const result=await fetch('/test/send',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({value,mode:new URLSearchParams(location.search).get('mode'),title:window.__mockChatTitle ?? '测试'})});
  if(!result.ok) throw Error('MOCK_FAILED');
  const ctx=window.SillyTavern.getContext(); ctx.chat.splice(0,ctx.chat.length,...await getChat());
  setTimeout(async()=>{ctx.chat.splice(0,ctx.chat.length,...await getChat());},1500);
 } finally {busy=false;}
}
`;
const tag='<bbi_image>sample</bbi_image>';
let sends=0, rolls=0, deletes=0, edits=0, imageGets=0;
const mockEngine=String.raw`export const regex_placement={USER_INPUT:1,AI_OUTPUT:2,SLASH_COMMAND:3}; export function getRegexedString(s){return String(s).replace(/<bbi_image\b[^>]*>[\s\S]*?<\/bbi_image\s*>/gi,'');} export function getRegexScripts(){return [];}`;
http.createServer(async (req,res)=>{
 const url=new URL(req.url,'http://localhost');
 const json=(x)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(x));};
 if(routes.has(url.pathname) || ['/test/send','/test/delete','/test/roll','/test/edit'].includes(url.pathname)){
  let raw=''; for await(const chunk of req) raw+=chunk;
  const body=JSON.parse(raw||'{}');
  if(url.pathname==='/test/send'){
   if(body.mode!=='pc'){res.statusCode=400;return json({error:'WRONG_HOST'});}
   const title=body.title ?? '测试';
   const targetChat=savedChats.get(title);
   if(!targetChat){res.statusCode=400;return json({error:'NO_CHAT'});}
   const n=++sends;
   targetChat.push({is_user:true,name:'你',mes:body.value,send_date:'u'+n});
    targetChat.push({is_user:false,name:'测试角色',mes:story('模拟回复 '+n),send_date:'a'+n,swipe_id:0});
    persist(title);
    if (!process.env.ST_REMOTE_MOCK_MANUAL_TAG) setTimeout(()=>{const m=targetChat.find(row=>row.send_date==='a'+n);m.mes+=tag;m.extra={bbiImage:{0:{sample:[{prompt:tag,path:'/user/images/sample.png',status:'ready'}]}}};persist(title);},Number(process.env.ST_REMOTE_MOCK_IMAGE_DELAY) || 1300);
    return json({ok:true});
   }
   if(url.pathname==='/test/delete'){
    if(!Number.isInteger(body.index)||body.index<0||body.index>=chat.length){res.statusCode=400;return json({error:'BAD_INDEX'});}
    chat.splice(body.index,1); deletes++; persist(); return json({ok:true});
   }
   if(url.pathname==='/test/roll'){
    rolls++;
    let row=chat.at(-1);
    if(row && !row.is_user){
     row.swipe_id=(row.swipe_id??0)+1; row.mes=story('重 Roll 回复 '+rolls); row.swipes=[story('已有旧回复'),row.mes]; row.send_date='r'+rolls; delete row.extra;
    }else{
     row={is_user:false,name:'测试角色',mes:story('重 Roll 回复 '+rolls),send_date:'r'+rolls,swipe_id:0};
     chat.push(row);
    }
    persist();
    const target=row;
    setTimeout(()=>{target.mes+=tag;target.extra={bbiImage:{[String(target.swipe_id??0)]:{sample:[{prompt:tag,path:'/user/images/sample.png',status:'ready'}]}}};persist();},1300);
    return json({ok:true});
   }
   if(url.pathname==='/test/edit'){
    if(!Number.isInteger(body.index)||body.index<0||body.index>=chat.length||typeof body.text!=='string'){res.statusCode=400;return json({error:'BAD_EDIT'});}
    chat[body.index].mes=body.text; edits++; persist(); return json({ok:true});
   }
  res.status=(n)=>{res.statusCode=n;return res;};res.set=(...x)=>res.setHeader(...x);res.json=json;
  return routes.get(url.pathname)({user:{profile:{handle:'tester'},directories:{chats:chatsRoot}},body},res);
 }
 if(url.pathname==='/api/chats/get'){
  let raw=''; for await(const chunk of req) raw+=chunk;
  const {file_name}=JSON.parse(raw||'{}');
  return json([{chat_metadata:{}},...(savedChats.get(file_name ?? '测试') ?? [])]);
 }
 if(url.pathname==='/test/advance-worker-clock' && req.method==='POST'){clockOffset+=65_000;return json({ok:true});}
 if(url.pathname==='/test/count')return json({sends,rolls,deletes,edits});
 if(url.pathname==='/'){res.setHeader('Content-Type','text/html');return res.end(html);}
 if(url.pathname==='/script.js'){res.setHeader('Content-Type','text/javascript');return res.end(code);}
 if(url.pathname==='/lib.js'){res.setHeader('Content-Type','text/javascript');return res.end('export const DOMPurify={sanitize:(s)=>s};');}
 if(url.pathname==='/scripts/chats.js'){res.setHeader('Content-Type','text/javascript');return res.end('export const hasPendingFileAttachment=()=>false; export const encodeStyleTags=(s)=>s; export const decodeStyleTags=(s)=>s;');}
 if(url.pathname==='/scripts/slash-commands.js'){res.setHeader('Content-Type','text/javascript');return res.end("export const COMMENT_NAME_DEFAULT='Note';");}
 if(url.pathname==='/scripts/power-user.js'){res.setHeader('Content-Type','text/javascript');return res.end('export const fixMarkdown=(s)=>s;');}
 if(url.pathname==='/scripts/utils.js'){res.setHeader('Content-Type','text/javascript');return res.end('export const canUseNegativeLookbehind=()=>true; export const escapeHtml=(s)=>String(s); export const escapeRegex=(s)=>String(s);');}
 if(url.pathname==='/scripts/extensions/regex/engine.js'){res.setHeader('Content-Type','text/javascript');return res.end(process.env.ST_REMOTE_MOCK_MANUAL_TAG ? 'export const getRegexedString = s => s; export const getRegexScripts = () => [];' : mockEngine);}
 if(url.pathname==='/user/images/sample.png'){if(++imageGets===1){res.statusCode=404;return res.end();}res.setHeader('Content-Type','image/png');return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGZoAAAAASUVORK5CYII=','base64'));}
 if(url.pathname.startsWith('/ext/') && /^\/(?:ext)\/(?:[\w.-]+\/)*[\w.-]+$/.test(url.pathname) && !url.pathname.includes('..')){
  const p='extension/'+url.pathname.slice(5);
  if(fs.existsSync(p)){res.setHeader('Content-Type', p.endsWith('.css')?'text/css':'text/javascript');return res.end(fs.readFileSync(p));}
 }
 res.statusCode=404; res.end();
}).listen(Number(process.env.ST_POC_TEST_PORT || 18876),'127.0.0.1');
