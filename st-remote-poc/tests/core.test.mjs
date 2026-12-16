import {floorRef,matchesFloor,canRetryMissing} from '../extension/recovery.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {makeRouter} from '../server/st-remote-poc.mjs';
import {parseSnapshot,sameChat,hasNewReply,imagePaths} from '../extension/model.js';
import {renderDisplayMessage,hideImageTagPrompt,displaySignature,DISPLAY_BLOCKED_TEXT,snapshotDepthMap,describeSnapshotMessage,SNAPSHOT_PLACEMENT} from '../extension/display.js';

function fixture() {
    const routes = new Map();
    let t = 100;
    makeRouter({post:(p,f)=>routes.set(p,f)},()=>t);
    const target={avatar:'角色.png',chat:'poc'};
    const tab='a'.repeat(32);
    const requestId='c'.repeat(32);
    let epoch;
    const call=(path,body={},handle='test')=>{
        let status=200,data;
        const res={set(){},status(n){status=n;return this;},json(x){data=x;return this;}};
        routes.get('/'+path)({user:handle ? {profile:{handle}}:null,body:{epoch,target,...body}},res);
        if (path==='observe' && handle==='test' && data?.epoch) epoch=data.epoch;
        return {status,data};
    };
    call('observe');
    return {call,target,tab,requestId,advance:n=>t+=n};
}
test('single receiver, duplicate submission, private by account and chat, no plaintext in observe',()=>{
    const {call,tab,requestId}=fixture();
    assert.equal(call('observe',{},null).status,401);
    assert.equal(call('enqueue',{requestId,text:'hello'}).data.error,'WORKER_OFFLINE');
    call('worker',{tab,take:true});
    assert.equal(call('worker',{tab:'b'.repeat(32)}).data.error,'ANOTHER_WORKER');
    assert.equal(call('enqueue',{requestId,text:' /send a'}).status,400);
    call('enqueue',{requestId,text:'hello'});
    assert.equal(call('enqueue',{requestId,text:'different'}).data.state,'queued');
    assert.equal(call('observe',{},'other').data.jobs.length,0);
    assert.equal(call('observe',{target:{avatar:'角色.png',chat:'other'}}).data.jobs.length,0);
    assert.ok(!JSON.stringify(call('observe').data).includes('hello'));
    const {job}=call('worker',{tab,take:true}).data;
    assert.equal(job.text,'hello');
    assert.equal(call('worker',{tab,take:true}).data.job,null);
    assert.notEqual(call('finish',{tab,id:requestId,claim:'invalid',state:'replied'}).status,200);
    assert.equal(call('finish',{tab,id:requestId,claim:job.claim,state:'replied'}).data.state,'replied');
    call('worker',{tab,take:true});
    assert.equal(call('enqueue',{requestId:'f'.repeat(32),text:'second'}).data.error,'WORKER_BUSY');
    assert.equal(call('finish',{tab,id:requestId,claim:job.claim,state:'done'}).data.state,'done');
    assert.equal(call('finish',{tab,id:requestId,claim:job.claim,state:'done'}).data.state,'done');
    assert.equal(call('enqueue',{requestId,text:'hello'}).data.state,'done');
});
test('expired queued request does not replay when worker returns',()=>{
    const {call,tab,requestId,advance}=fixture();
    call('worker',{tab,take:true}); call('enqueue',{requestId,text:'hello'});
    advance(120001);
    assert.equal(call('worker',{tab,take:true}).data.job,null);
    assert.equal(call('observe').data.jobs[0].state,'blocked');
});
test('lost receipt is marked unknown, never re-delivered',()=>{
    const {call,tab,requestId,advance}=fixture();
    call('worker',{tab,take:true}); call('enqueue',{requestId,text:'hello'}); call('worker',{tab,take:true});
    advance(600001);
    assert.equal(call('worker',{tab,take:true}).data.job,null);
    assert.equal(call('observe').data.jobs[0].state,'unknown');
});
test('snapshot validation, prefix check, source origin, swipe and tag matching',()=>{
    assert.equal(sameChat({chat:'a',avatar:'x'},{chat:'a',avatar:'y'}),false);
    assert.throws(()=>parseSnapshot({}));
    const before=parseSnapshot([{chat_metadata:{}},{mes:'hello'}]);
    const tag='<bbi_image>cat</bbi_image>';
    const reply={mes:'reply'+tag,extra:{bbiImage:{0:{a:[
        {status:'ready',prompt:tag,path:'/user/images/cat.png'},
        {status:'ready',prompt:tag,path:'//elsewhere.invalid/user/images/g.png'},
        {status:'ready',prompt:'old',path:'/user/images/old.png'},
    ]}}}};
    assert.equal(hasNewReply(before,[...before,{is_user:true,mes:'test'},reply]),true);
    assert.equal(hasNewReply(before,[{mes:'changed'},{is_user:true,mes:'test'},reply]),false);
    assert.deepEqual(imagePaths(reply,'https://st.test'),['/user/images/cat.png']);
    assert.deepEqual(imagePaths({...reply,swipe_id:1},'https://st.test'),[]);
});

test('late background worker may accept one queued task but expired or changed worker cannot claim it', () => {
    const {call,tab,requestId,advance}=fixture();
    const next = 'd'.repeat(32);
    const otherTab = 'e'.repeat(32);
    const observe = () => call('observe').data;
    assert.equal(observe().workerPresence,'absent');
    call('worker',{tab,take:true});
    assert.equal(observe().workerPresence,'fresh');
    assert.equal(call('observe',{target:{avatar:'角色.png',chat:'other'}}).data.workerPresence,'other-chat');
    advance(65_000);
    assert.equal(observe().workerPresence,'delayed');
    assert.equal(observe().ready,true);
    assert.equal(call('enqueue',{requestId,text:'background'}).data.state,'queued');
    assert.equal(call('worker',{tab:otherTab,take:true}).data.error,'ANOTHER_WORKER');
    assert.equal(call('worker',{tab,take:'true'}).data.job,null);
    assert.equal(call('worker',{tab,take:true}).data.job.id,requestId);
    assert.equal(call('worker',{tab,take:true}).data.job,null);
    assert.equal(call('enqueue',{requestId,text:'background'}).data.state,'claimed');
    advance(75_001);
    assert.equal(observe().workerPresence,'expired');
    assert.equal(observe().ready,false);
    assert.equal(call('enqueue',{requestId:next,text:'offline'}).data.error,'WORKER_OFFLINE');
});
test('active desktop work pins its original owner even when actual presence expires', () => {
    const {call,tab,requestId,advance}=fixture();
    const otherTab='e'.repeat(32);
    call('worker',{tab,take:true});
    assert.equal(call('enqueue',{requestId,text:'one active send'}).data.state,'queued');
    const {job}=call('worker',{tab,take:true}).data;
    advance(65_000);
    assert.equal(call('worker',{tab,take:false}).data.job,null);
    assert.equal(call('observe').data.workerPresence,'fresh');
    assert.equal(call('observe').data.ready,false);
    assert.equal(call('finish',{tab,id:requestId,claim:job.claim,state:'replied'}).data.state,'replied');
    advance(75_001);
    assert.equal(call('observe').data.workerPresence,'expired');
    assert.equal(call('observe').data.online,false);
    assert.equal(call('worker',{tab:otherTab,take:true}).data.error,'ANOTHER_WORKER');
    assert.equal(call('worker',{tab,take:false}).data.job,null);
    assert.equal(call('observe').data.ready,false);
    advance(600_001);
    assert.equal(call('worker',{tab:otherTab,take:true}).data.job,null);
    assert.equal(call('observe').data.jobs[0].state,'unknown');
    assert.equal(call('observe').data.ready,true);
});
test('new queue epoch rejects retry; heartbeat may report online without accepting work',()=>{
    const {call,tab,requestId}=fixture();
    call('worker',{tab,take:false});
    assert.equal(call('observe').data.online,true);
    assert.equal(call('observe').data.ready,false);
    assert.equal(call('enqueue',{requestId,text:'test'}).data.error,'WORKER_NOT_READY');
    call('worker',{tab,take:true});
    assert.equal(call('observe').data.ready,true);
    assert.equal(call('enqueue',{epoch:'previous',requestId,text:'test'}).data.error,'QUEUE_RESET');
    assert.equal(call('observe').data.jobs.length,0);
    assert.equal(call('enqueue',{requestId,text:'test'}).data.state,'queued');
});


test('observe shares only safe same-chat readiness reasons and the server version', () => {
    const {call,tab,requestId}=fixture();
    for (const blocker of ['DRAFT','MODEL_OFFLINE','ATTACHMENT','GENERATING','EDITING','INPUT_MISSING']) {
        call('worker',{tab,take:false,blocker});
        const d=call('observe').data;
        assert.equal(d.workerBlocker,blocker);
        assert.equal(d.online,true);
        assert.equal(d.ready,false);
    }
    assert.match(call('observe').data.serverVersion,/^\d+\.\d+\.\d+$/);
    const scope = call('observe').data.draftScope;
    assert.match(scope,/^[a-f0-9]{64}$/);
    assert.equal(scope,call('observe').data.draftScope);
    assert.notEqual(scope,call('observe',{},'other').data.draftScope);
    assert.notEqual(scope,call('observe',{target:{avatar:'角色.png',chat:'another'}}).data.draftScope);
    assert.equal(call('observe',{},'other').data.workerBlocker,'');
    assert.equal(call('observe',{target:{avatar:'角色.png',chat:'other'}}).data.workerBlocker,'');
    call('worker',{tab,take:false,blocker:'untrusted draft text'});
    assert.equal(call('observe').data.workerBlocker,'');
    call('worker',{tab,take:true,blocker:'DRAFT'});
    assert.equal(call('observe').data.workerBlocker,'');
    call('enqueue',{requestId,text:'synthetic'});
    assert.equal(call('observe').data.workerBlocker,'BUSY');
    assert.equal(call('observe').data.ready,false);
});

test('repository root manifest exposes installable extension entry points', () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const rootManifest = JSON.parse(readFileSync(path.join(repoRoot, 'manifest.json'), 'utf8'));
    const extensionDir = path.join(repoRoot, 'st-remote-poc', 'extension');
    const nestedManifest = JSON.parse(readFileSync(path.join(extensionDir, 'manifest.json'), 'utf8'));
    assert.equal(rootManifest.version, nestedManifest.version);
    const runtime = readFileSync(path.join(extensionDir, 'index.js'), 'utf8');
    assert.ok(runtime.includes(`const VERSION = '${rootManifest.version}'`));
    assert.ok(runtime.includes('version: VERSION'));
    assert.ok(runtime.includes('version:VERSION, serverVersion:'));
    const server = readFileSync(path.join(repoRoot, 'st-remote-poc', 'server', 'st-remote-poc.mjs'), 'utf8');
    assert.ok(server.includes(`const VERSION = '${rootManifest.version}'`));
    assert.equal(rootManifest.display_name, nestedManifest.display_name);
    assert.match(rootManifest.js, /^st-remote-poc\/extension\//);
    assert.match(rootManifest.css, /^st-remote-poc\/extension\//);
    assert.ok(existsSync(path.join(repoRoot, rootManifest.js)));
    assert.ok(existsSync(path.join(repoRoot, rootManifest.css)));
    assert.ok(existsSync(path.join(extensionDir, 'model.js')));
});

test('display uses the supplied native formatter and falls back without exposing raw html',()=>{
    const message={name:'角色',isSystem:false,isUser:false,messageId:3};
    let formattedRaw='';
    const native=renderDisplayMessage('正文<secret>x</secret>',message,{
        format:(raw,name,isSystem,isUser,messageId,overrides,isReasoning)=>{
            formattedRaw=`${raw}|${name}|${isSystem}|${isUser}|${messageId}|${JSON.stringify(overrides)}|${isReasoning}`;
            return '<p><strong>正文</strong></p>';
        },
        filterOnly:()=>{throw new Error('unused');},
    });
    assert.equal(native.mode,'html');
    assert.equal(native.html,'<p><strong>正文</strong></p>');
    assert.equal(formattedRaw,'正文<secret>x</secret>|角色|false|false|3|{}|false');

    const filtered=renderDisplayMessage('正文<secret>x</secret>',message,{
        format:()=>{throw new Error('formatter failed');},
        filterOnly:()=> '正文  可见',
    });
    assert.deepEqual(filtered,{mode:'text',text:'正文  可见',degraded:true,blocked:false});

    const styled=renderDisplayMessage('正文<secret>x</secret>',message,{
        format:()=>{throw new Error('formatter failed');},
        filterOnly:()=> '<span class="beautified">正文可见</span>',
        sanitize:()=> '<span class="beautified">正文可见</span>',
    });
    assert.equal(styled.mode,'html');
    assert.equal(styled.html,'<span class="beautified">正文可见</span>');
    assert.equal(styled.degraded,true);

    const sanitizeFailed=renderDisplayMessage('正文<secret>x</secret>',message,{
        format:()=>{throw new Error('formatter failed');},
        filterOnly:()=> '<span>正文可见</span>',
        sanitize:()=>{throw new Error('sanitize failed');},
    });
    assert.equal(sanitizeFailed.mode,'text');
    assert.equal(sanitizeFailed.text,DISPLAY_BLOCKED_TEXT);
    assert.equal(sanitizeFailed.blocked,true);

    const blocked=renderDisplayMessage('正文<secret>x</secret>',message,{
        format:()=>{throw new Error('formatter failed');},
        filterOnly:()=>{throw new Error('filter failed');},
    });
    assert.equal(blocked.mode,'text');
    assert.equal(blocked.text,DISPLAY_BLOCKED_TEXT);
    assert.equal(blocked.blocked,true);
    assert.ok(!blocked.text.includes('<secret>'));
});

test('display cache signature changes with raw content or display settings generation',()=>{
    const message={name:'角色',isUser:false,isSystem:false,swipe:0,messageId:1};
    assert.equal(displaySignature('a',message,'g1'),displaySignature('a',message,'g1'));
    assert.notEqual(displaySignature('a',message,'g1'),displaySignature('b',message,'g1'));
    assert.notEqual(displaySignature('a',message,'g1'),displaySignature('a',message,'g2'));
    assert.equal(displaySignature('raw-secret',message,'g1').includes('raw-secret'),false);
});

test('snapshot message type/depth drive display metadata and cache signatures',()=>{
    const rows=[
        {name:'你',is_user:true,mes:'u'},
        {name:'角色',is_user:false,mes:'old',swipe_id:0,extra:{}},
        {name:'系统',is_system:true,mes:'s'},
        {name:'角色',is_user:false,mes:'旁白',extra:{type:'narrator'}},
        {name:'角色',is_user:false,mes:'latest',extra:{}},
    ];
    const depths=snapshotDepthMap(rows);
    assert.deepEqual(depths,[3,2,null,1,0]);
    assert.deepEqual(describeSnapshotMessage(rows,0,depths),{
        messageId:0,name:'你',isUser:true,isSystem:false,isNarrator:false,
        placement:SNAPSHOT_PLACEMENT.USER_INPUT,depth:3,swipe:0,extra:undefined,
    });
    const narrator=describeSnapshotMessage(rows,3,depths);
    assert.equal(narrator.placement,SNAPSHOT_PLACEMENT.SLASH_COMMAND);
    assert.equal(narrator.isNarrator,true);
    assert.equal(narrator.depth,1);
    const before=describeSnapshotMessage(rows,1,depths);
    const beforeSig=displaySignature(rows[1].mes,before,'g1');
    const appended=[
        ...rows,
        {name:'你',is_user:true,mes:'new-u'},
        {name:'角色',is_user:false,mes:'new-a',extra:{}},
    ];
    const after=describeSnapshotMessage(appended,1,snapshotDepthMap(appended));
    assert.equal(after.depth,4);
    assert.notEqual(displaySignature(appended[1].mes,after,'g1'),beforeSig);
    const typeChanged=describeSnapshotMessage([
        ...rows.slice(0,1),
        {...rows[1],extra:{type:'narrator'}},
        ...rows.slice(2),
    ],1,depths);
    assert.notEqual(displaySignature(rows[1].mes,typeChanged,'g1'),beforeSig);
});

test('observe exposes a chat-file version that changes without waiting for expiry', (t) => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'st-remote-version-'));
    t.after(() => rmSync(root, {recursive:true, force:true}));
    mkdirSync(path.join(root, 'poc'), {recursive:true});
    const file = path.join(root, 'poc', 'poc.jsonl');
    writeFileSync(file, '{"chat_metadata":{}}\n{"mes":"one"}\n');
    const routes = new Map();
    makeRouter({post:(p,f)=>routes.set(p,f)});
    function observe() {
        let data;
        const res = { set(){}, status(){return this;}, json(value){data=value;return this;} };
        routes.get('/observe')({
            user:{profile:{handle:'test'}, directories:{chats:root}},
            body:{target:{avatar:'poc.png',chat:'poc'}},
        }, res);
        return data.chatVersion;
    }
    const first = observe();
    assert.match(first, /^v1:/);
    assert.equal(observe(), first);
    writeFileSync(file, '{"chat_metadata":{}}\n{"mes":"one"}\n{"mes":"two"}\n');
    const second = observe();
    assert.match(second, /^v1:/);
    assert.notEqual(second, first);
});

test('chat version rejects path traversal and absent directories',()=>{
    const routes = new Map();
    makeRouter({post:(p,f)=>routes.set(p,f)});
    function observe(target, directories) {
        let data;
        routes.get('/observe')({
            user:{profile:{handle:'test'}, ...(directories ? {directories} : {})},
            body:{target},
        }, { set(){}, status(){return this;}, json(value){data=value;} });
        return data.chatVersion;
    }
    assert.equal(observe({avatar:'poc.png',chat:'poc'}), null);
    assert.equal(observe({avatar:'../evil.png',chat:'poc'}, {chats:'/tmp/chats'}), null);
    assert.equal(observe({avatar:'poc.png',chat:'../evil'}, {chats:'/tmp/chats'}), null);
});

test('recovery actions are referenced, deduplicated and finish without send states',()=>{
    const {call,tab}=fixture();
    call('worker',{tab,take:true,recoveryProtocol:2});
    const ref={index:2,sendDate:'a2',swipeId:1,isUser:false,contentVersion:'a'.repeat(14)};
    const deleteId='d'.repeat(32);
    assert.equal(call('enqueue',{requestId:'e'.repeat(32),action:'delete',ref:{index:2}}).status,400);
    assert.equal(call('enqueue',{requestId:deleteId,action:'delete',ref}).data.state,'queued');
    assert.equal(call('enqueue',{requestId:deleteId,action:'delete',ref}).data.state,'queued');
    const claimed=call('worker',{tab,take:true,recoveryProtocol:2}).data.job;
    assert.equal(claimed.action,'delete');
    assert.deepEqual(claimed.ref,ref);
    assert.equal(claimed.text,undefined);
    assert.equal(call('finish',{tab,id:deleteId,claim:claimed.claim,state:'replied'}).status,409);
    const finished=call('finish',{tab,id:deleteId,claim:claimed.claim,state:'done'}).data;
    assert.equal(finished.state,'done');
    assert.equal(finished.action,'delete');
    assert.equal(finished.reason,'MESSAGE_DELETED');
    call('worker',{tab,take:true,recoveryProtocol:2});
    const rollId='f'.repeat(32);
    assert.equal(call('enqueue',{requestId:rollId,action:'roll',ref}).data.state,'queued');
    const roll=call('worker',{tab,take:true,recoveryProtocol:2}).data.job;
    assert.equal(roll.action,'roll');
    assert.equal(call('finish',{tab,id:rollId,claim:roll.claim,state:'done'}).data.reason,'ROLL_FINISHED');
    assert.ok(!JSON.stringify(call('observe').data).includes('hello'));
});

test('floor write is bound to the original position, content and swipe',()=>{
    const a={send_date:'A',mes:'alpha'}, b={send_date:'B',mes:'bravo',swipe_id:0}, c={send_date:'C',mes:'charlie'};
    const ref=floorRef([a,b,c],1);
    assert.ok(matchesFloor([a,b,c],ref,'delete'));
    assert.ok(!matchesFloor([b,c],ref,'delete'));
    assert.ok(!matchesFloor([a,{...b,mes:'changed'},c],ref,'edit'));
    assert.ok(!matchesFloor([a,{...b,swipe_id:1},c],ref,'edit'));
    assert.ok(!matchesFloor([a,b,c,{...b}],ref,'delete'));
    assert.equal(floorRef([{mes:'no date'}],0),null);
    assert.ok(!matchesFloor([a,b,c],ref,'roll'));
    const pending={ref,action:'delete',epoch:'original',startedAt:100};
    assert.ok(canRetryMissing(pending,{epoch:'original'},[a,b,c],101));
    assert.ok(!canRetryMissing(pending,{epoch:'reset'},[a,b,c],101));
    assert.ok(!canRetryMissing(pending,{epoch:'original'},[a,b,c],120100));
});

test('recovery status is read-only, isolated and still works without a ready worker',()=>{
    const { call, tab, target }=fixture();
    const ref=floorRef([{send_date:'A',mes:'sample'}],0);
    const requestId='e'.repeat(32);
    const data={requestId,action:'delete',ref};
    assert.deepEqual(call('recovery-status',{requestId}).data,{job:null});
    assert.equal(call('enqueue',data).status,409);
    call('worker',{tab,take:true,recoveryProtocol:2});
    assert.equal(call('enqueue',data).data.state,'queued');
    assert.equal(call('recovery-status',{requestId}).data.job.state,'queued');
    assert.equal(call('recovery-status',{requestId},'other').data.job,null);
    assert.equal(call('recovery-status',{requestId,target:{...target,chat:'other'}}).status,409);
    assert.equal(call('recovery-status',{requestId,epoch:'other'}).data.error,'QUEUE_RESET');
    assert.equal(call('worker',{tab,take:true}).data.job,null);
    assert.equal(call('recovery-status',{requestId}).data.job.reason,'VERSION_MISMATCH');
    assert.equal(call('enqueue',data).data.state,'blocked');
});

test('manual tag requires matching desktop capability, pins floor, and claims only once', () => {
    const {call,tab,requestId,target}=fixture();
    const ref={index:1,sendDate:'assistant-1',swipeId:0,isUser:false,contentVersion:'a'.repeat(14)};
    const ready={tab,take:true,recoveryProtocol:2,tagProtocol:2,tagStatus:'ready'};
    call('worker',{...ready,tagStatus:'TAG_AUTO_SETTINGS'});
    assert.equal(call('observe').data.tagStatus,'TAG_AUTO_SETTINGS');
    assert.equal(call('enqueue',{requestId,action:'tag',ref}).data.error,'TAG_AUTO_SETTINGS');
    call('worker',ready);
    assert.equal(call('enqueue',{requestId,action:'tag',ref:{...ref,isUser:true}}).status,400);
    assert.equal(call('enqueue',{requestId,action:'tag',ref}).data.state,'queued');
    assert.equal(call('enqueue',{requestId,action:'tag',ref:{...ref,index:2}}).data.error,'REQUEST_CONFLICT');
    assert.equal(call('observe',{target:{...target,chat:'other'}}).data.tagStatus,null);
    assert.equal(call('observe').data.jobs[0].ref,undefined);
    const {job}=call('worker',ready).data;
    assert.deepEqual(job.ref,ref);
    assert.equal(job.text,undefined);
    assert.equal(call('worker',ready).data.job,null);
    assert.equal(call('finish',{tab,id:requestId,claim:job.claim,state:'done'}).data.reason,'TAG_SAVED');
    assert.equal(call('recovery-status',{requestId}).data.job.state,'done');
});

test('desktop must remain manual at claim and native text task can finish without an image', () => {
    const {call,tab,requestId}=fixture();
    const ready={tab,take:true,recoveryProtocol:2,tagProtocol:2,tagStatus:'ready'};
    const ref={index:0,sendDate:'assistant-1',swipeId:0,isUser:false,contentVersion:'a'.repeat(14)};
    call('worker',ready);
    call('enqueue',{requestId,action:'tag',ref});
    assert.equal(call('worker',{...ready,tagStatus:'TAG_AUTO_SETTINGS'}).data.job,null);
    assert.equal(call('recovery-status',{requestId}).data.job.reason,'TAG_AUTO_SETTINGS');
    const sendId='f'.repeat(32);
    assert.equal(call('enqueue',{requestId:sendId,text:'ordinary'}).data.state,'queued');
    const {job}=call('worker',ready).data;
    const receipt={tab,id:sendId,claim:job.claim};
    call('finish',{...receipt,state:'replied'});
    assert.equal(call('finish',{...receipt,state:'text_done'}).data.reason,'REPLY_SAVED_MANUAL');
    assert.equal(call('observe').data.ready,true);
});

test('manual tag missing receipt cannot be replayed from an unchanged snapshot', () => {
    const rows=[{mes:'first reply',send_date:'a',swipe_id:0,is_user:false}];
    const ref=floorRef(rows,0);
    const pending={action:'tag',ref,epoch:'e',startedAt:100};
    assert.ok(matchesFloor(rows,ref,'tag'));
    assert.equal(canRetryMissing(pending,{epoch:'e'},rows,101),false);
});


test('reader reserves empty image slots without exposing prompt or swallowing prose at a stray opener', () => {
    const raw='前文<bbi_image>正文继续\n<bbi_image>hidden fixture prompt</bbi_image>后文';
    assert.equal(hideImageTagPrompt(raw),'前文正文继续\n<div data-bbi-slot=""></div>后文');
    assert.equal(hideImageTagPrompt('无生图标签'),'无生图标签');
});

test('only the compatible tag worker can report a confirmed no-write and free the queue', () => {
    const {call,tab,requestId}=fixture();
    const capabilities={tab,take:true,recoveryProtocol:2,tagProtocol:2,tagStatus:'ready'};
    const ref={index:0,sendDate:'assistant-1',swipeId:0,isUser:false,contentVersion:'a'.repeat(14)};
    call('worker',{...capabilities,tagProtocol:1});
    assert.equal(call('enqueue',{requestId,action:'tag',ref}).data.error,'VERSION_MISMATCH');
    call('worker',capabilities);
    call('enqueue',{requestId,action:'tag',ref});
    const {job}=call('worker',capabilities).data;
    assert.equal(call('finish',{tab,id:requestId,claim:job.claim,state:'no_tags'}).data.reason,'TAG_NO_CHANGE');
    assert.equal(call('observe').data.ready,true);
    assert.equal(call('recovery-status',{requestId}).data.job.state,'no_tags');
});
