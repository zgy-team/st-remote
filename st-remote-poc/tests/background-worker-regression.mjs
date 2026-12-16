import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const { chromium }=createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE);
const base='http://127.0.0.1:18895';
const host=spawn(process.execPath,[fileURLToPath(new URL('./mock-host.mjs',import.meta.url))],{
    cwd:fileURLToPath(new URL('../',import.meta.url)),
    env:{...process.env,ST_POC_TEST_PORT:'18895'},stdio:'inherit',
});
let browser;
async function inspectCount(){return (await(await fetch(base+'/test/count')).json()).sends;}
async function advanceClock(){assert.equal((await fetch(base+'/test/advance-worker-clock',{method:'POST'})).ok,true);}
async function open(page, mode, label){
    await page.goto(base+'/?mode='+mode,{waitUntil:'networkidle'});
    await page.getByRole('button',{name:'st-remote · 跨设备遥控',exact:true}).click();
    await page.getByRole('button',{name:label,exact:true}).click();
}
try{
    for(let i=0;i<100;i++){try{if((await fetch(base+'/test/count')).ok)break;}catch{} await new Promise(resolve=>setTimeout(resolve,70));}
    browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,args:['--no-sandbox']});
    const [pc,phone]=await Promise.all([browser.newPage(),browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true})]);
    let paused=false, resumed=0, busyBeats=0;
    let finishSend;
    const sendingGate = new Promise(resolve => { finishSend=resolve; });
    await pc.route('**/test/send',async route=>{await sendingGate;return route.continue();});
    await pc.route('**/api/plugins/st-remote-poc/worker',route=>{
        if(paused)return route.abort();
        if(route.request().postDataJSON()?.take===false)busyBeats++;
        resumed++;return route.continue();
    });
    await Promise.all([open(pc,'pc','电脑接单'),open(phone,'phone','手机遥控')]);
    const state=phone.locator('.nvui-remote-state');
    const submit=phone.getByRole('button',{name:'发送到电脑',exact:true});
    const input=phone.getByRole('textbox',{name:'发给电脑酒馆'});
    await phone.waitForFunction(()=>!document.querySelector('.nvui-remote-compose button').disabled);
    paused=true;
    await advanceClock();
    await state.getByText('电脑后台响应较慢', {exact:false}).waitFor({timeout:7000});
    await input.fill('Background task: a quiet seashore.');
    await submit.click();
    await state.getByText('消息已排队，等待电脑后台页面响应',{exact:false}).waitFor({timeout:7000});
    assert.equal(await inspectCount(),0);
    const before=resumed;
    paused=false;
    await pc.evaluate(()=>window.dispatchEvent(new Event('online')));
    try {
        for(let i=0;i<60 && !busyBeats;i++)await new Promise(resolve=>setTimeout(resolve,150));
        assert.ok(busyBeats>0,'busy desktop must heartbeat independently of blocked native send');
        assert.equal(await inspectCount(),0);
        assert.equal(await submit.isDisabled(),true);
    } finally { finishSend(); }
    await phone.locator('.nvui-remote-message').filter({hasText:'模拟回复 1'}).waitFor({timeout:15000});
    assert.ok(resumed>before);
    assert.equal(await inspectCount(),1);
    paused=true;
    await advanceClock();
    await advanceClock();
    await state.getByText('电脑接单页已久未响应',{exact:false}).waitFor({timeout:7000});
    assert.equal(await submit.isDisabled(),true);
    paused=false;
    await pc.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await phone.waitForFunction(()=>!document.querySelector('.nvui-remote-compose button').disabled,null,{timeout:12000});
    assert.equal(await inspectCount(),1);
    console.log(JSON.stringify({ok:true,backgroundGapSeconds:65,recoveredExactlyOnce:true,busyBeats,expiryStopsNewSubmissions:true}));
} finally{await browser?.close();host.kill();}
