import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { PreviewDrag } from './drag.mjs';
import { Simulator } from './simulator.mjs';
import { touchdown } from './flights.mjs';
const require=createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const out=fileURLToPath(new URL('../build/screens/',import.meta.url));
mkdirSync(out,{recursive:true});
const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome',headless:true});
const errors=[];
try {
    const page=await browser.newPage({viewport:{width:900,height:892},reducedMotion:'reduce'});
    page.on('pageerror',e=>{console.error(e);errors.push(e.message);});
    page.on('console',m=>{if(m.type()==='error') console.error(m.text());});
    const locate=selector=>page.locator(selector);
    const click=selector=>locate(selector).click();
    const watchChart=()=>page.evaluate(()=>{
        const ctx=CanvasRenderingContext2D.prototype;
        window.plotText=[];
        window.previousText=ctx.fillText;
        ctx.fillText=function(label,x,y,...rest) {
            if (this.canvas.id==='thr-canvas') {
                if (this.textAlign==='left' && y===13) window.plotText=[];
                window.plotText.push({label,x,y,align:this.textAlign,color:this.fillStyle});
            }
            return window.previousText.call(this,label,x,y,...rest);
        };
    });
    async function checkNavigation(interceptClick) {
        // Exercise the real hit areas without a detour through FLARE. In one
        // host, consume the synthesized click while a profile is showing.
        await page.evaluate(intercept=>{
            if (intercept) {
                window.blockClick=e=>{
                    if (e.target.closest('.thr-tabs,.thr-scale,.thr-zoom') && !document.querySelector('#thr-chart').hidden)
                        e.stopImmediatePropagation();
                };
                document.addEventListener('click',window.blockClick,true);
            }
        },interceptClick);
        await watchChart();
        const step=async(selector,view,range)=>{
            const box=await locate(selector).boundingBox();
            assert.ok(box,selector+' is not visible');
            await page.evaluate(()=>{
                window.previousSurface=document.querySelector('#thr-canvas');
                window.plotText=[];
            });
            await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
            await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
            const result=await page.evaluate(()=>{
                const el=s=>document.querySelector(s);
                const marks=window.plotText||[];
                const yMax=Math.max(...marks.map(v=>v.y));
                const c=el('#thr-canvas');
                return {view:el('[aria-selected=true]').getAttribute('data-view'),
                    replaced:!window.previousSurface.isConnected && c!==window.previousSurface &&
                        c.parentElement===el('#thr-plot') && el('#thr-plot').querySelectorAll('canvas').length===1,
                    profile:c.getAttribute('data-profile'),
                    range:el('.thr-scale [aria-pressed=true]').textContent,
                    title:el('#thr-chart-title').textContent,readout:el('#thr-readout').textContent,
                    first:marks[0]?.label,axis:marks.filter(t=>t.y===yMax).map(t=>t.label),
                    offsets:marks.filter(t=>/^[LR] [\d,]+$/.test(t.label)).map(t=>t.label),
                    planTicks:marks.filter(t=>t.y<yMax && t.align==='center').map(t=>[t.label,t.x]),
                    lowerTicks:marks.filter(t=>t.y===yMax && t.align==='center').map(t=>[t.label,t.x])};
            });
            const app=view==='approach';
            assert.equal(result.view,view,selector+' did not switch profiles');
            assert.equal(result.range,range,selector+' did not switch range');
            assert.ok(result.replaced,'Coherent must not retain a same-size texture from the previous graph');
            assert.equal(result.profile,{'8 NM':'approach-8','2 NM':'approach-2',
                'Full RWY':'runway-full','TD zone':'runway-zone'}[range]);
            assert.match(result.title,app?/THR elev/:/RWY/);
            assert.match(result.readout,app?/To THR/:/Pos\./);
            assert.match(result.first,app?/^Ht/:/^Plan/);
            assert.equal(result.axis.at(-1),app?'NM':'ft');
            if (app) {
                assert.equal(result.axis[0],range==='8 NM'?'8':'2');
                const bound=range==='8 NM'?'2,500':'600';
                assert.deepEqual(result.offsets,['L '+bound,'R '+bound],'The entire ±2.5° sector must fit');
            }
            else {
                assert.equal(result.planTicks.at(-1)[0],range==='Full RWY'?'10,827':'3,000','Only the plan changes range');
                assert.equal(result.axis.at(-2),'3,000','Vertical profile stays at TD zone scale');
                if (range==='TD zone') assert.deepEqual(result.planTicks,result.lowerTicks,'Tick labels and X positions');
            }
        };
        await step('[data-view=approach]','approach','8 NM');
        // Hover must move the actual overlay on an unchanged canvas, not
        // just the numbers below a potentially cached simulator texture.
        const box=await locate('#thr-plot').boundingBox();
        const move=async(x,y)=>{
            const px=box.x+box.width*x;
            await page.mouse.move(px,box.y+box.height*y);
            const pos=await page.evaluate(()=>{
                const readout=document.querySelector('#thr-readout b').textContent;
                const lines=Array.from(document.querySelectorAll('#thr-plot .thr-sample'),line=>{
                    const rect=line.getBoundingClientRect();
                    const dot=line.firstChild.getBoundingClientRect();
                    return [rect.x, dot.x+dot.width/2];
                });
                return {readout,lines};
            });
            assert.equal(pos.lines.length,2);
            for (const line of pos.lines) for(const val of line) assert.ok(Math.abs(val-px)<4,'Cursor out of sync');
            return parseFloat(pos.readout);
        };
        const far=await move(.36,.22);
        const near=await move(.68,.82);
        assert.ok(far>near+2 && near>0,'Both approach overlays follow the current sample');
        await click('#thr-zoom [data-zoom=in]');
        await page.waitForFunction(()=>window.plotText.some(t=>t.label==='2×'));
        const zoomLimit=await page.evaluate(()=>window.plotText.find(t=>/^L /.test(t.label)).label);
        assert.ok(Number(zoomLimit.slice(2).replace(',',''))<2500,'Zoom reveals smaller lateral deviations');
        await step('#thr-close','approach','2 NM');
        await step('#thr-full','approach','8 NM');
        await step('#thr-close','approach','2 NM');
        await step('[data-view=runway]','runway','TD zone');
        await step('#thr-full','runway','Full RWY');
        await step('#thr-close','runway','TD zone');
        await step('#thr-full','runway','Full RWY');
        await step('[data-view=approach]','approach','2 NM');
        await step('#thr-full','approach','8 NM');
        await step('[data-view=runway]','runway','Full RWY');
        await step('#thr-close','runway','TD zone');
        // A consumed click must not drop a step; a normal down + click
        // must not apply the step twice. Inspect the actual painted titles.
        await click('#thr-zoom [data-zoom=in]');
        await page.waitForFunction(()=>window.plotText.filter(t=>t.label==='2×').length===2);
        await click('#thr-zoom [data-zoom=reset]');
        await page.waitForFunction(()=>window.plotText.every(t=>!String(t.label).includes('×')));
        const ticks=await page.evaluate(()=>{
            document.removeEventListener('click',window.blockClick,true);
            CanvasRenderingContext2D.prototype.fillText=window.previousText;
            const top=window.plotText.find(t=>t.label==='THR → TD').y;
            return window.plotText.filter(t=>t.y>top && t.align!=='center' && t.label!=='ft');
        });
        const axis=(anchor,color)=>ticks.filter(t=>t.align===anchor && t.color===color).sort((a,b)=>a.y-b.y);
        const vs=axis('right','#ffd18b'), agl=axis('left','#80ccff');
        assert.deepEqual(vs.map(t=>t.label),['−600','−400','−200','0'],'Sink decreases down the left axis');
        assert.deepEqual(agl.map(t=>t.label),['60','40','20','0'],'AGL on the right');
        assert.equal(vs.at(-1).y,agl.at(-1).y,'On a descent the two zeroes align');
        console.log('Direct profile / range switches passed, click intercepted:',interceptClick);
    }
    // The lower plot, including the locked cursor, must not move by a single
    // pixel when switching the plan range. Check actual paint, not just state.
    async function checkFixedProfile() {
        const compare=save=>page.evaluate(save=>{
            const g=document.querySelector('ingamepanel-threshold-lr').link.panel.graph;
            const c=g.canvas, y=Math.floor((g.lowerStart-8)*g.scale*c.height/c.clientHeight);
            const data=c.getContext('2d').getImageData(0,y,c.width,c.height-y).data;
            if (save) window.savedProfile=data;
            const same=data.length===window.savedProfile.length && data.every((v,i)=>v===window.savedProfile[i]);
            const point=g.points[g.selected];
            return {same,time:point.t,locked:g.locked,plan:g.max,
                aligned:[point,...g.record.touches].every(p=>g.x(p)===g.airX(p))};
        },save);
        const start=await compare(true);
        assert.equal(start.locked,true);
        for (const id of ['#thr-close','#thr-full']) {
            await click(id);
            await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
            const next=await compare(false);
            assert.equal(next.plan,id==='#thr-full'?10827:3000);
            assert.equal(next.aligned,id==='#thr-close','Align cursor and every touchdown only in TD zone');
            assert.equal(next.locked,true);
            assert.equal(next.time,start.time);
            assert.ok(next.same,'Changing plan range must not alter the lower profile');
        }
        await page.evaluate(()=>{delete window.savedProfile;});
    }
    async function checkSignedScale(bounced) {
        const axes=await page.evaluate(()=>{
            const g=document.querySelector('ingamepanel-threshold-lr').link.panel.graph;
            const ctx=CanvasRenderingContext2D.prototype, fill=ctx.fillText;
            const r=g.record, zoom=g.zoom, labels=[];
            ctx.fillText=function(value,x,y) {
                if (this.canvas===g.canvas && this.fillStyle==='#ffd18b' && this.textAlign==='right') labels.push({value,y});
                return fill.call(this,value,x,y);
            };
            const ticks=record=>{
                labels.length=0;
                g.set(record,'runway',zoom);
                g.draw();
                return labels.sort((a,b)=>a.y-b.y).map(t=>Number(t.value.replace('−','-').replace(',','')));
            };
            try {
                const normal=ticks(r);
                const last=r.touches.at(-1).t;
                // A climb after final contact must not open a positive band.
                // A climb BEFORE touchdown must, even with zero bounces.
                const path=r.path.map(p=>({...p,vs:p.t>last?1200:-Math.abs(p.vs)}));
                const descent=ticks({...r,path});
                const i=path.findIndex(p=>p.s>50 && p.t<0);
                path[i].vs=1;
                const positive=ticks({...r,path});
                return {normal,descent,positive};
            } finally {
                ctx.fillText=fill;
                g.set(r,'runway',zoom);
                g.draw();
            }
        });
        for (const ticks of Object.values(axes)) {
            assert.ok(ticks[0]<0 && ticks.includes(0) && ticks.every((n,i)=>!i || n>ticks[i-1]));
        }
        assert.equal(axes.normal.at(-1)>0,bounced);
        assert.equal(axes.descent.at(-1),0,'No positive band for rollout or bounce count alone');
        assert.ok(axes.positive.at(-1)>0,'A real positive sample needs space below zero');
    }
    async function checkTail() {
        const result=await page.evaluate(()=>{
            const g=document.querySelector('ingamepanel-threshold-lr').link.panel.graph;
            const c=g.canvas, ctx=c.getContext('2d');
            const last=g.airPoints.at(-1), scale=g.scale*c.width/c.clientWidth;
            const x=Math.ceil((g.airX(last)+10)*scale), end=Math.floor((g.airX({s:g.airMax})-3)*scale);
            const y=Math.round(c.height-30*scale), top=Math.round((g.lowerStart+28)*scale);
            const pixels=ctx.getImageData(x,top,end-x,y-top+2).data;
            let blue=0,orange=0;
            for (let j=0;j<pixels.length;j+=4) {
                if (pixels[j+3]<110) continue;
                if (pixels[j+2]-pixels[j]>70) ++blue;
                if (pixels[j]-pixels[j+2]>70) ++orange;
            }
            return {stop:g.airMax,coverage:g.heightPoints.at(-1).s,blue,orange,
                hasGround:g.heightPoints.some(p=>p.t>last.t && p.s<=g.airMax && p.h===0),
                finalContact:last.t===g.record.touches.at(-1).t};
        });
        assert.equal(result.stop,3000);
        assert.ok(result.coverage>=result.stop && result.finalContact && result.hasGround);
        assert.ok(result.blue>20,'AGL must extend beyond TD');
        assert.equal(result.orange,0,'V/S must stop at the final touchdown');
    }
    async function checkZoneLimits() {
        const ranges=await page.evaluate(()=>{
            const g=document.querySelector('ingamepanel-threshold-lr').link.panel.graph;
            const r=g.record, zoom=g.zoom, selected=g.selected, locked=g.locked;
            const measure=data=>{
                g.set(data,'runway',true);
                g.draw();
                return [g.max,g.airMax,g.airPoints.at(-1).t,
                        data.touches.every(p=>p.s<=g.max && g.x(p)===g.airX(p)),
                        g.heightPoints.at(-1).s<=Math.min(data.length,data.path.at(-1).s)];
            };
            try {
                const twice=p=>({...p,s:p.s*2});
                return [
                    measure({...r,touches:r.touches.map(twice),path:r.path.map(twice)}),
                    measure({...r,length:2200}),
                    measure({...r,path:r.path.filter(p=>p.t<=2.2)})
                ];
            } finally {
                g.set(r,'runway',zoom);
                g.selected=selected;
                g.locked=locked;
                g.draw();
            }
        });
        assert.deepEqual(ranges,[
            [4500,4500,2,true,true],   // second touchdown beyond 3,000 ft
            [2200,2200,2,true,true],   // never draw past the runway end
            [3000,3000,2,true,true]    // no made-up samples after recording ends
        ]);
    }
    async function checkZoom() {
        const tick=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
        const read=()=>page.evaluate(()=>{
            const {graph:g,loads}=document.querySelector('ingamepanel-threshold-lr').link.panel;
            const bounds=w=>[w.start,w.end,w.factor].map(x=>Number(x.toFixed(6)));
            return {top:bounds(g.upper),bottom:bounds(g.lower),linked:g.upper===g.lower,
                locked:g.locked,point:g.u(g.points[g.selected]),time:loads.record?bounds(loads.time):null};
        });
        const wheel=async(selector,ratio,y,delta)=>{
            const [x,py]=await locate(selector).evaluate((el,[ratio,y])=>{
                const panel=document.querySelector('ingamepanel-threshold-lr').link.panel;
                const nav=(el.id==='thr-plot'?panel.graph:panel.loads).nav;
                const box=el.getBoundingClientRect();
                window.oldSurface=el.querySelector('canvas');
                return [box.x+nav.left+ratio*nav.width,box.y+y*box.height];
            },[ratio,y]);
            await page.mouse.move(x,py);
            await page.mouse.wheel(0,delta);
            await page.waitForFunction(()=>!window.oldSurface.isConnected);
            return [x,py];
        };
        const pan=async([x,y],dx)=>{
            await page.mouse.move(x,y);
            await page.mouse.down();
            await page.mouse.move(x+dx,y,{steps:4});
            await page.mouse.up();
            await tick();
        };
        const plot=locate('#thr-plot'), zoom='#thr-zoom [data-zoom=';
        assert.ok(await locate(zoom+'reset]').isDisabled());
        const original=await locate('#thr-canvas').evaluate(c=>c.toDataURL());
        await click(zoom+'in]');
        await tick();
        const td=await read();
        assert.deepEqual(td.top,[840,2340,2],'Zoom around TD, not the middle of the runway');
        assert.ok(td.linked);
        assert.notEqual(await locate('#thr-canvas').evaluate(c=>c.toDataURL()),original);
        await click(zoom+'reset]');
        await tick();
        assert.equal(await locate('#thr-canvas').evaluate(c=>c.toDataURL()),original,'Reset restores the painted profile');
        const point=await wheel('#thr-plot',.25,.78,-100);
        const zone=await read();
        assert.ok(zone.linked && Math.abs(zone.bottom[0]-375)<8,'Zoom at the pointer on either plot');
        await pan(point,50);
        const moved=await read();
        assert.ok(!moved.locked && moved.top[0]<zone.top[0],'Panning must not pin a sample');
        assert.deepEqual(moved.top,moved.bottom);
        await click('#thr-full');
        assert.deepEqual((await read()).bottom,moved.bottom);
        const upper=await wheel('#thr-plot',.45,.25,-100);
        assert.equal((await read()).top[2],2);
        assert.deepEqual((await read()).bottom,moved.bottom,'Full RWY zoom must not change the vertical profile');
        await page.mouse.dblclick(...upper);
        await tick();
        const full=await read();
        assert.deepEqual(full.top,[0,10827,1]);
        assert.ok(!full.locked);
        assert.deepEqual(full.bottom,moved.bottom);
        await wheel('#thr-plot',.5,.78,100);
        assert.deepEqual((await read()).bottom,[0,3000,1]);
        await click('#thr-close');
        for(let i=0;i<5;i++) await plot.press('=');
        await tick();
        assert.equal((await read()).top[2],16);
        assert.ok(await locate(zoom+'in]').isDisabled());
        await plot.press('Home');
        await tick();
        assert.equal((await read()).top[0],0,'Keyboard inspection reveals off-screen samples');
        await click('#thr-reset');
        await tick();
        const anchor=await read();
        assert.ok(!anchor.locked && anchor.top[0]<anchor.point && anchor.top[1]>anchor.point && anchor.top[2]===16);
        await plot.press('-');
        await tick();
        assert.equal((await read()).bottom[2],8);
        await plot.press('0');
        await tick();
        await click('[data-view=approach]');
        const app=await wheel('#thr-plot',.75,.2,-100);
        const approach=await read();
        assert.ok(approach.linked && approach.top[2]===2);
        await pan(app,-350);
        assert.deepEqual((await read()).bottom,[-4,0,2],'Pan stops at the threshold');
        await click('#thr-close');
        assert.deepEqual((await read()).top,[-2,0,1]);
        await click(zoom+'in]');
        await tick();
        assert.deepEqual((await read()).top,[-1,0,2]);
        await click('#thr-full');
        assert.deepEqual((await read()).top,[-8,0,1]);
        await click('[data-view=flare]');
        const load=await wheel('#thr-loads',.5,.6,-100);
        await pan(load,55);
        const time=(await read()).time;
        assert.ok(time[0]<-.375 && time[2]===2);
        await click('#thr-load-zoom [data-zoom=in]');
        await tick();
        assert.equal((await read()).time[2],4);
        await click('[data-view=runway]');
        assert.deepEqual((await read()).bottom,[0,3000,1]);
        await click('[data-view=flare]');
        assert.equal((await read()).time[2],4,'Tab changes keep separate zoom levels');
        await click('#thr-load-zoom [data-zoom=reset]');
        await tick();
        assert.deepEqual((await read()).time,[-1,1.5,1]);
        await click('[data-view=runway]');
        console.log('Profile zoom, reset, pan, pointer and keyboard checks passed');
    }
    async function checkDistance() {
        const fields=()=>locate('#thr-readout b').allTextContents();
        const marks=()=>page.evaluate(()=>window.plotText.map(t=>t.label));
        const settings=async unit=>{
            await click('#thr-settings');
            await click('[data-distance='+unit+']');
            await click('#thr-apply');
            await page.waitForFunction(unit=>document.querySelector('#thr-readout>div:nth-child(4) small').textContent===unit,unit);
        };
        assert.deepEqual(await fields(),['1,680 ft','0.0 ft','−139 fpm','L 6.2 ft','+6.4°','131 kt']);
        await click('#thr-settings');
        await click('[data-distance=m]');
        await click('#thr-config [data-dismiss]');
        assert.equal((await fields())[0],'1,680 ft','Cancel must not apply the selected unit');
        await watchChart();
        await page.evaluate(()=>{window.ftSurface=document.querySelector('#thr-canvas');});
        await settings('m');
        assert.ok(await page.evaluate(()=>!window.ftSurface.isConnected));
        assert.match(await locate('#thr-chart-title').textContent(),/3,300 × 60 m/);
        assert.deepEqual(await fields(),['512 m','0.0 ft','−139 fpm','L 1.9 m','+6.4°','131 kt']);
        const values=await locate('#thr-notes b').allTextContents();
        assert.deepEqual(values,['56.0 ft','512 m · 15.5%','2,788 m','1,405 m']);
        const zone=await marks();
        for(const label of ['Plan · m','L 30','R 30','AGL · ft','ABS V/S · fpm']) assert.ok(zone.includes(label),label);
        assert.equal(zone.filter(x=>x==='914').length,2,'Both aligned axes end at 3,000 ft in meters');
        await locate('ingame-ui').screenshot({path:join(out,'cockpit-runway-m.png')});
        await click('#thr-full');
        assert.ok((await marks()).includes('3,300') && (await marks()).includes('914'));
        await click('#thr-close');
        await locate('#thr-plot').press('Home');
        assert.equal((await fields())[4],'+2.0°','Pitch comes from the selected threshold sample');
        assert.match(await locate('#thr-td').textContent(),/PITCH\+6.4°/,'Header pitch stays at touchdown');
        await click('#thr-zoom [data-zoom=in]');
        await settings('ft');
        assert.equal((await fields())[0],'0 ft');
        assert.equal((await fields())[4],'+2.0°');
        assert.ok((await marks()).includes('2×'),'Changing units kept the selected point and zoom');
        await click('#thr-zoom [data-zoom=reset]');
        await click('#thr-reset');
        await click('[data-view=approach]');
        await settings('m');
        for(const label of ['Ht above THR · ft','CL offset · m','L 800','R 800','±2.5°','NM','GS · kt'])
            assert.ok((await marks()).includes(label),label);
        assert.deepEqual(await fields(),['0.00 NM','56 ft','−570 fpm','L 1.9 m','128 kt']);
        assert.match(await locate('#thr-chart-title').textContent(),/10 ft/);
        await click('#thr-close');
        assert.ok((await marks()).includes('L 200'));
        await click('#thr-full');
        await click('[data-view=flare]');
        assert.match(await locate('#thr-flare-data').textContent(),/AGL ft/);
        await click('[data-view=runway]');
        await settings('ft');
        await page.evaluate(()=>{CanvasRenderingContext2D.prototype.fillText=window.previousText;});
        console.log('Runway and centerline units, sample pitch and cursor retention passed');
    }
    async function checkHistoryAndReplay() {
        // Connect the packaged manual panel to a full WASM logbook. All
        // status, paging, settings and report messages cross the real wire.
        const sim=new Simulator();
        sim.ask('hz 5');
        for(let i=0;i<100;i++){
            sim.event('FlightLoaded');
            touchdown(sim,{start:.2,fps:10,rate:151+i,zulu:12000+60*i,reverse:i%2===0});
        }
        await page.exposeFunction('requestRecorder',command=>sim.ask(command));
        await page.evaluate(()=>{
            const link=document.querySelector('ingamepanel-threshold-lr').link;
            window.previousTx=link.tx;
            link.tx=async(_topic,cmd)=>{
                for(const packet of await window.requestRecorder(cmd)) link.receive(packet);
            };
            link.poll();
        });
        await page.waitForFunction(()=>document.querySelector('#thr-metrics').textContent.includes('−250'));
        await click('#thr-history');
        const step=async(selector,range)=>{
            await click(selector);
            await page.waitForFunction(range=>document.querySelector('#thr-page').textContent===range,range);
        };
        assert.equal(await locate('#thr-page').textContent(),'1–8 / 100');
        assert.ok(await locate('#thr-newer').isDisabled());
        for(let i=8;i<100;i+=8) await step('#thr-older',(i+1)+'–'+Math.min(i+8,100)+' / 100');
        assert.ok(await locate('#thr-older').isDisabled());
        await step('#thr-newer','89–96 / 100');
        await step('#thr-older','97–100 / 100');
        await click('[data-id="1"]');
        await page.waitForFunction(()=>document.querySelector('#thr-metrics').textContent.includes('−151'));
        await page.clock.fastForward(2500);
        assert.match(await locate('#thr-metrics').textContent(),/−151/);
        await click('#thr-settings');
        await click('[data-distance=m]');
        await click('#thr-replay');
        await locate('ingame-ui').screenshot({path:join(out,'cockpit-settings.png')});
        await click('#thr-apply');
        await page.waitForFunction(()=>document.querySelector('#thr-phase').textContent.includes('REC off'));
        assert.equal(sim.state().phase,'replay');
        assert.equal(sim.state().runwayMeters,true);
        assert.equal(await locate('#thr-kind').textContent(),'Replay');
        assert.match(await locate('#thr-chart-title').textContent(),/3,300 × 60 m/);
        touchdown(sim,{start:.2,rate:456});
        await page.clock.fastForward(1600);
        assert.equal(sim.state().oldest,1);
        assert.match(await locate('#thr-metrics').textContent(),/−151/);
        await click('#thr-history');
        assert.equal(await locate('#thr-page').textContent(),'97–100 / 100');
        await step('#thr-newer','89–96 / 100');
        await locate('ingame-ui').screenshot({path:join(out,'cockpit-history.png')});
        await click('.thr-follow');
        await page.waitForFunction(()=>document.querySelector('#thr-metrics').textContent.includes('−250'));
        await click('#thr-settings');
        assert.equal(await locate('#thr-replay').getAttribute('aria-checked'),'true');
        await click('#thr-replay');
        await click('#thr-apply');
        await page.waitForFunction(()=>document.querySelector('#thr-kind').textContent==='Landing');
        assert.notEqual(sim.state().phase,'replay');
        assert.equal(sim.state().runwayMeters,true);
        await page.evaluate(()=>{document.querySelector('ingamepanel-threshold-lr').link.tx=window.previousTx;});
        sim.close();
        console.log('100-entry history, archived selection and Replay mode passed');
    }
    async function capture(name,width,height) {
        if(width) await page.setViewportSize({width,height});
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
        await page.screenshot({path:join(out,name+'.png')});
        const state=await page.evaluate(()=>{
            const main=document.querySelector('.thr-main'), body=document.querySelector('#thr');
            return {width:body.clientWidth, content:main.scrollWidth, main:main.clientHeight, scroll:main.scrollHeight,
                    plot:document.querySelector('#thr-canvas').clientHeight};
        });
        console.log(name,state);
        assert.ok(state.content <= state.width+1,'Main content too wide: '+name);
        if (name==='minimum') assert.ok(state.scroll<=state.main+1,'Zoom controls pushed the rollout below the window');
    }
    page.setDefaultTimeout(4500);
    await page.goto(new URL('../dist/Landing-Rate-Preview.html',import.meta.url).href);
    assert.equal(await page.title(),'Landing Rate · MSFS 2024');
    await locate('.thr-card-values').waitFor();
    // Prevent Chromium changing raster backends halfway through the pixel comparisons.
    await page.evaluate(()=>{
        const get=HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext=function(type,options){
            if (this.id==='thr-canvas' && type==='2d') options={...options,willReadFrequently:true};
            return get.call(this,type,options);
        };
    });
    await capture('card',600,366);
    assert.deepEqual(await locate('.thr-line span').allTextContents(),['REL V/S','ABS V/S','G FORCE','BOUNCES']);
    assert.match(await locate('.thr-line-normal').innerText(),/−216/);
    assert.match(await locate('.thr-line-vertical').innerText(),/−139/);
    assert.match(await locate('#thr-summary').innerText(),/1\.27/);
    assert.equal(await locate('.thr-line').count(),4);
    assert.match(await locate('#thr-summary').innerText(),/BOUNCES/);
    assert.equal(await locate('.thr-main').isVisible(),false);
    assert.equal(await page.evaluate(()=>document.querySelector('ingamepanel-threshold-lr').link.panel.record),null);
    assert.ok((await locate('ingame-ui').boundingBox()).height<=210);
    await click('#thr-exit');
    assert.equal(await locate('ingame-ui').isVisible(),false);
    await click('#demo-open');
    await locate('#thr-summary').waitFor();
    await capture('card-mini',306,334);
    await page.setViewportSize({width:900,height:985});
    await click('#thr-toggle');
    await locate('#thr-metrics .thr-field').first().waitFor();
    assert.match(await locate('#thr-metrics').innerText(),/−216/);
    assert.deepEqual(await locate('#thr-metrics .thr-label').allTextContents(),['REL V/S','ABS V/S','G FORCE']);
    const fieldNotes=()=>locate('#thr-metrics .thr-field').evaluateAll(nodes=>
        nodes.map(n=>n.querySelector('.thr-extra')?.textContent||null));
    assert.deepEqual(await fieldNotes(),['Slope +0.60%',null,'0 bounces']);
    const variations=await page.evaluate(()=>{
        const panel=document.querySelector('ingamepanel-threshold-lr').link.panel;
        const original=panel.record;
        try {
            return [-.8,0,undefined].map(slopePct=>{
                panel.display({...original,slopePct});
                const cols=Array.from(document.querySelectorAll('#thr-metrics .thr-field'));
                const tops=cols.map(col=>col.querySelector('.thr-value').getBoundingClientRect().top);
                return [cols[0].querySelector('.thr-extra')?.textContent||null, Math.max(...tops)-Math.min(...tops)];
            });
        } finally { panel.display(original); }
    });
    assert.deepEqual(variations,[['Slope −0.80%',0],['Slope 0.00%',0],[null,0]]);
    assert.match(await locate('#thr-td').innerText(),/SLIP/);
    assert.match(await locate('#thr-td').innerText(),/131 kt/);
    assert.match(await locate('#thr-metrics').innerText(),/−139/);
    assert.match(await locate('#thr-metrics').innerText(),/1\.27/);
    assert.match(await locate('#thr-readout').innerText(),/ABS V\/S\s+−139 fpm/);
    await capture('runway');
    await checkZoom();
    const grip=locate('#thr-grip');
    const size=(await locate('ingame-ui').boundingBox()).height;
    await grip.press('ArrowUp');
    assert.equal((await locate('ingame-ui').boundingBox()).height,size-30);
    await grip.press('ArrowDown');
    await click('#thr-toggle');
    assert.ok((await locate('ingame-ui').boundingBox()).height<=210);
    await click('#thr-toggle');
    await click('#thr-full');
    await capture('full',760,795);
    await checkTail();
    const plot=locate('#thr-plot');
    const initial=await plot.getAttribute('aria-valuenow');
    await plot.press('ArrowRight');
    await page.waitForFunction(i=>document.querySelector('#thr-plot').getAttribute('aria-valuenow')!==i,initial);
    await click('#thr-reset');
    await page.waitForFunction(i=>document.querySelector('#thr-plot').getAttribute('aria-valuenow')===i,initial);
    // Identical pointer X means very different distances on Full RWY.
    // Move between the plan and the THR -> TD profile and read each scale.
    const rect=await plot.boundingBox();
    const inspect=async(y,lo,hi)=>{
        await page.mouse.move(rect.x+rect.width/2,rect.y+y*rect.height);
        await page.waitForFunction(([lo,hi])=>{
            const pos=Number(document.querySelector('#thr-readout b').innerText.replace(/[^0-9]/g,''));
            return pos>=lo && pos<=hi;
        },[lo,hi]);
    };
    await inspect(.78,1430,1530);
    const pitchCell=locate('#thr-readout>div:nth-child(5) b');
    const flarePitch=await pitchCell.textContent();
    assert.match(flarePitch,/^\+5\.\d°$/);
    await inspect(.20,5150,5500);
    assert.equal(await pitchCell.textContent(),'+0.2°','Hover over the plan shows rollout pitch');
    await inspect(.78,1430,1530);
    assert.equal(await pitchCell.textContent(),flarePitch,'Hover over the profile returns to the flare sample');
    await page.mouse.click(rect.x+rect.width/2,rect.y+.78*rect.height);
    await checkFixedProfile();
    await click('#thr-close');
    await click('#thr-reset');
    await inspect(.20,1430,1530);
    const planPosition=await plot.getAttribute('aria-valuenow');
    await inspect(.78,1430,1530);
    assert.equal(await plot.getAttribute('aria-valuenow'),planPosition,'Same horizontal position selects the same sample');
    await click('#thr-full');
    await checkSignedScale(false);
    await click('#thr-reset');
    await click('[data-view=approach]');
    await capture('approach');
    await click('#thr-close');
    assert.equal(await locate('#thr-close').getAttribute('aria-pressed'),'true');
    await click('[data-view=flare]');
    await capture('flare',830,890);
    await click('#thr-history');
    await capture('history');
    await click('[data-id="2"]');
    await page.waitForFunction(()=>document.querySelector('#thr-kind').innerText==='Go-around');
    assert.equal(await locate('#thr-runway').textContent(),'18R');
    assert.doesNotMatch(await locate('#thr-metrics').innerText(),/−216/);
    await click('[data-view=runway]');
    await capture('go-around');
    const missedRange=await page.evaluate(()=>{
        const g=document.querySelector('ingamepanel-threshold-lr').link.panel.graph;
        const r=g.record, zoom=g.zoom;
        try {
            const path=r.path.map(p=>({...p,s:p.s*3}));
            g.set({...r,path},'runway',true);
            g.draw();
            return [g.max,g.airMax,g.airPoints.at(-1).t===path.at(-1).t,g.max>=path.at(-1).s];
        } finally {
            g.set(r,'runway',zoom);
            g.draw();
        }
    });
    assert.deepEqual(missedRange,[4500,4500,true,true],'Keep the complete overflight even without a touchdown');
    await click('#thr-history');
    await click('[data-id="1"]');
    await page.waitForFunction(()=>document.querySelector('#thr-runway').innerText==='36L');
    assert.equal(await locate('.thr-contact button').count(),2);
    await click('.thr-contact button:nth-child(2)');
    await page.waitForFunction(()=>document.querySelector('#thr-readout').innerText.includes('−691 fpm'));
    assert.match(await locate('.thr-contact button:nth-child(2)').innerText(),/#2 −345 \/ −691 fpm 1\.46 G/);
    assert.match(await locate('#thr-metrics').innerText(),/−284/,'The first contact stays in the headline');
    const bounced=await page.evaluate(()=>{
        const g=document.querySelector('ingamepanel-threshold-lr').link.panel.graph;
        return {last:g.airPoints.at(-1).s,first:g.airPoints.some(p=>p.t===0 && p.h===0),
            rebound:g.airPoints.some(p=>p.t>0 && p.h>5),end:g.airPoints.at(-1).t,
            plan:g.points.at(-1).t};
    });
    assert.equal(Math.round(bounced.last),1768);
    assert.ok(bounced.first && bounced.rebound && bounced.end===2 && bounced.plan>2);
    await checkTail();
    await checkFixedProfile();
    await checkSignedScale(true);
    await checkZoneLimits();
    await capture('bounce');
    // A zoom centred on the second contact can hide the first one. Jumping
    // back must bring the first marker into view, without losing the zoom.
    await click('#thr-close');
    for(let i=0;i<4;i++) await plot.press('=');
    await page.waitForFunction(()=>document.querySelector('#thr-zoom [data-zoom=in]').disabled);
    const contactInView=()=>page.evaluate(()=>{
        const g=document.querySelector('ingamepanel-threshold-lr').link.panel.graph;
        return [g.lower.factor,...g.record.touches.map(t=>g.lower.contains(t.s))];
    });
    assert.deepEqual(await contactInView(),[16,false,true]);
    await click('.thr-contact button:first-child');
    assert.deepEqual(await contactInView(),[16,true,false]);
    await click('#thr-full');
    await click('#thr-settings');
    await click('#thr-popup');
    assert.equal(await locate('#thr-popup').getAttribute('aria-checked'),'false');
    await click('[data-hz="15"]');
    await click('#thr-plus');
    await capture('settings');
    await click('#thr-apply');
    await page.waitForFunction(()=>document.querySelector('#thr-hz').innerText==='16 Hz');
    assert.equal(await page.evaluate(()=>sampleState.popup),false);
    await click('#thr-history');
    await click('.thr-follow');
    await page.waitForFunction(()=>document.querySelector('#thr-runway').innerText==='18R');
    await click('#thr-close');
    assert.ok(await locate('#thr-zoom [data-zoom=reset]').isDisabled(),'History entries start with their own range');
    await capture('narrow',465,802);
    await capture('small',375,785);
    await click('[data-view=approach]');
    await capture('small-approach');
    await click('[data-view=flare]');
    await capture('small-flare');
    await click('[data-view=runway]');
    await capture('landscape',844,410);
    await capture('medium',560,787);
    await capture('minimum',300,685);
    await page.evaluate(()=>{sampleState.list=[];sampleState.phase='ready';});
    await locate('#thr-wait').waitFor();
    await capture('standby',600,720);
    // Exercise both actual packaged documents, not only the preview. Stub
    // only the host view lifecycle and its two listeners. All responses come
    // from the WASM demo above; no browser-side rate calculation is involved.
    await page.reload();
    await locate('.thr-card-values').waitFor();
    const payload=await page.evaluate(()=>({state:sampleState,pages:sampleEvents}));
    const base=new URL('../dist/qiuyue-msfs2024-landing-rate/html_ui/InGamePanels/ThresholdLR/',import.meta.url);
    const read=name=>readFileSync(new URL(name,base),'utf8');
    await page.setViewportSize({width:2560,height:1600});
    await page.clock.install();
    const stub=({state,pages})=>{
        window.sent=[];
        window.rect=[];
        window.viewportScreenHeight=1600;
        window.screenHeight=1600;
        window.virtualHeight=194;
        window.TemplateElement=class extends HTMLElement { connectedCallback(){} disconnectedCallback(){} };
        window.checkAutoload=()=>{};
        window.Coherent={trigger(...args){window.rect.push(args);}};
        window.toolbarChanges=[];
        window.RegisterToolBarListener=ready=>{
            window.connectToolbar=ready;
            return {
                onPanelActiveChange(f){window.toolbarActive=f;},
                setButtonEnabled(id,enabled){window.toolbarChanges.push([id,enabled]);},
                unregister(){}
            };
        };
        window.RegisterCommBusListener=connected=>{window.connectBus=connected; return {
            on(event,cb){window[event]=cb;},unregister(){},
            callWasm(event,cmd){
                window.sent.push(cmd);
                let response=[];
                if (cmd.startsWith('config ')) {
                    const [,hz,popup,meters,replay]=cmd.split(' ');
                    Object.assign(state,{hz:+hz,popup:popup==='1',runwayMeters:meters==='1',
                        phase:replay==='1'?'replay':'ready'});
                    response=[state];
                }
                if (cmd==='state' && !window.holdPoll) response=[state];
                if (cmd.startsWith('get ')) {
                    response=pages[cmd.split(' ')[1]].slice().reverse();
                    response.unshift(response[0]);  // out of order and a duplicate
                }
                response.forEach(p=>setTimeout(()=>window.THRESHOLD_LR_RESPONSE_V1(JSON.stringify(p)),1));
            }
        };};
        customElements.define('ingame-ui',class extends HTMLElement{
            sendRect(){
                const box=this.getBoundingClientRect();
                window.virtualHeight=box.height;
                window.rect.push(['size',box.width,box.height]);
            }
            closePanel(){window.calledClose=true;}
        });
    };
    for(const auto of [true,false]) {
        const html=read(auto?'ThresholdLRNotice.html':'ThresholdLR.html');
        const body=html.match(/<ingamepanel-threshold-lr[\s\S]*<\/ingamepanel-threshold-lr>/)[0];
        const files=Array.from(html.matchAll(/<script src="\.\/([^"]+)"/g),m=>m[1]);
        assert.equal(files.length,5);
        await page.goto('about:blank');
        await page.setContent('<!DOCTYPE html><html><head><style>body{margin:0;background:#a7c2da} ingame-ui {display:flex;width:50vh;position:absolute;top:3vh;left:0;flex-direction:column} .panelInvisible{display:none}'+
            read('panel.css')+'</style></head><body>'+body+'</body></html>');
        await page.evaluate(stub,payload);
        await page.addScriptTag({content:'window.DragDropHandler='+PreviewDrag.toString()+';'});
        for (const file of files) await page.addScriptTag({content:read(file)});
        assert.deepEqual(await page.evaluate(()=>window.sent),[],'no handshake before view registration');
        assert.deepEqual(await page.evaluate(()=>window.toolbarChanges),[]);
        await page.evaluate(()=>window.connectBus());
        if(auto) {
            await page.evaluate(()=>window.connectToolbar());
            assert.deepEqual(await page.evaluate(()=>window.toolbarChanges),[['PANEL_THRESHOLD_LR_SUMMARY',false]]);
            assert.deepEqual(await page.evaluate(()=>window.sent),['popup-ready']);
            assert.equal(await locate('ingame-ui').isVisible(),false);
            const popup=()=>page.evaluate(s=>window.THRESHOLD_LR_LANDING_V1(JSON.stringify(s)),payload.state.list[0]);
            const sim=new Simulator();
            touchdown(sim,{start:.3,late:15,bounce:true});
            const [initial]=sim.popups, updates=sim.updates;
            sim.close();
            // Send the actual first frame before any state poll returns.
            const cardValues=()=>locate('#thr-summary .thr-line b').allTextContents();
            const refine=packet=>page.evaluate(s=>window.THRESHOLD_LR_LANDING_UPDATE_V1(JSON.stringify(s)),packet);
            await page.evaluate(s=>{
                window.holdPoll=true;
                window.THRESHOLD_LR_LANDING_V1(JSON.stringify(s));
            },initial);
            assert.ok(await locate('#thr-summary').isVisible());
            assert.match(await locate('.thr-line-normal span').innerText(),/est\./);
            assert.deepEqual((await cardValues()).slice(1),['−139','1.00','0']);
            await refine(updates[0]);
            assert.equal((await cardValues())[2],'1.27');
            await refine(updates[1]);
            assert.equal(await locate('.thr-line-normal span').innerText(),'REL V/S');
            await page.clock.fastForward(2100);
            await refine(updates.at(-1));
            await refine(updates[0]);
            await page.evaluate(s=>window.THRESHOLD_LR_RESPONSE_V1(JSON.stringify({
                type:'state',list:[s],phase:'rollout',storage:true,hz:s.hz,active:s.id
            })),initial);
            assert.deepEqual(await cardValues(),['−216','−139','1.27','1'],'Late state cannot overwrite bounce and peak');
            assert.equal(await page.evaluate(()=>window.sent.filter(x=>x==='popup-shown').length),1);
            assert.equal(await page.evaluate(()=>window.sent.some(x=>x.startsWith('get '))),false);
            await page.clock.fastForward(8000);
            await refine(updates.at(-1));
            await page.evaluate(()=>{window.holdPoll=false;});
            assert.equal(await locate('#thr-shortcut').isVisible(),true);
            assert.equal(await locate('#thr-summary').isVisible(),false);
            assert.deepEqual(await page.evaluate(()=>window.rect.at(-1)),['size',53,53]);
            const before=await page.evaluate(()=>window.sent.length);
            await page.clock.fastForward(2200);
            assert.equal(await page.evaluate(()=>window.sent.length),before,'icon stops polling');
            await popup();
            await locate('#thr-summary').waitFor();
            await page.evaluate(()=>window.toolbarActive('PANEL_THRESHOLD_LR_REPORT',true));
            await popup();
            assert.equal(await locate('ingame-ui').isVisible(),false,'do not cover an existing manual panel');
            await page.evaluate(()=>window.toolbarActive('PANEL_THRESHOLD_LR_REPORT',false));
            await popup();
        } else {
            await page.evaluate(()=>document.querySelector('ingame-ui').classList.remove('panelInvisible'));
            assert.deepEqual(await page.evaluate(()=>window.toolbarChanges),[],'Never disable the manual button');
            await locate('.thr-card-values').waitFor();
            const manual=await page.evaluate(state=>{
                const send=s=>window.THRESHOLD_LR_RESPONSE_V1(JSON.stringify(s));
                send({...state,list:[],active:0});
                window.THRESHOLD_LR_LANDING_V1(JSON.stringify({...state.list[0],kind:'rollout'}));
                const result=[document.querySelector('.thr-line-normal b')?.textContent,
                    document.querySelector('#thr').classList.contains('thr-idle'),window.sent.includes('popup-shown')];
                send(state);
                return result;
            },payload.state);
            assert.deepEqual(manual,['−216',false,false],'An open manual card updates without a second popup');
        }
        await locate('.thr-card-values').waitFor();
        const card=await locate('ingame-ui').boundingBox();
        const surface=()=>locate('#thr').evaluate(n=>getComputedStyle(n).backgroundColor);
        const foldedSurface=await surface();
        assert.deepEqual(await locate('.thr-line span').allTextContents(),['REL V/S','ABS V/S','G FORCE','BOUNCES']);
        assert.ok(card.x<55 && card.y<65 && card.width<585 && card.height<320);
        assert.ok(await locate('.thr-line-normal b').evaluate(b=>parseFloat(getComputedStyle(b).fontSize)>=28));
        if (auto) await locate('ingame-ui').screenshot({path:join(out,'cockpit-summary.png')});
        await click('#thr-minimize');
        assert.equal(await locate('#thr-shortcut').isVisible(),true);
        assert.deepEqual(await page.evaluate(()=>window.rect.at(-1)),['size',53,53]);
        const shortcut=locate('#thr-shortcut');
        const icon=await shortcut.boundingBox();
        assert.equal(icon.x,0,'default icon is flush left');
        const opacity=()=>shortcut.evaluate(n=>Number(getComputedStyle(n).opacity));
        assert.ok(await opacity()<.7,'icon should be translucent when idle');
        if (auto) await locate('ingame-ui').screenshot({path:join(out,'cockpit-icon.png')});
        await page.mouse.move(icon.x+24,icon.y+24);
        assert.equal(await opacity(),1);
        await page.mouse.down();
        await page.mouse.move(icon.x+144,icon.y+109,{steps:8});
        await page.mouse.up();
        await page.clock.fastForward(1200);
        const moved=await shortcut.boundingBox();
        assert.deepEqual(moved,{...icon,x:120,y:icon.y+85},'a drop must not open the summary or snap back');
        await click('#thr-shortcut');
        await locate('.thr-card-values').waitFor();
        assert.deepEqual(await locate('ingame-ui').boundingBox(),{...card,x:moved.x,y:moved.y});
        await click('#thr-minimize');
        assert.deepEqual(await shortcut.boundingBox(),moved,'keep the drop position across minimize/restore');
        await click('#thr-shortcut');
        await click('#thr-toggle');
        await locate('#thr-canvas').waitFor();
        await page.clock.fastForward(10500);
        assert.equal(await locate('#thr-canvas').isVisible(),true);
        assert.ok(await page.evaluate(()=>document.querySelector('ingamepanel-threshold-lr').link.panel.record.path.length>100));
        const expanded=await locate('ingame-ui').boundingBox();
        assert.ok(expanded.height>960 && expanded.height<1440 && expanded.width>card.width);
        assert.deepEqual(await fieldNotes(),['Slope +0.60%',null,'0 bounces']);
        await checkNavigation(auto);
        assert.equal(await surface(),foldedSurface,'Summary and report must share the same gray and opacity');
        if (auto) {
            for (const tab of ['flare','approach','runway']) {
                await click('[data-view='+tab+']');
                await locate('ingame-ui').screenshot({path:join(out,'cockpit-'+tab+'.png')});
                const layout=await locate('.thr-main').evaluate(n=>[n.scrollHeight,n.clientHeight,n.scrollWidth,n.clientWidth]);
                assert.ok(layout[0]<=layout[1]+1 && layout[2]<=layout[3]+1,tab+' requires scrolling: '+layout);
            }
            await checkDistance();
        } else await checkHistoryAndReplay();
        const box=await locate('#thr-grip').boundingBox();
        const initial=(await locate('ingame-ui').boundingBox()).height;
        await page.mouse.move(box.x+10,box.y+10);
        const nativeUpdates=()=>page.evaluate(()=>window.rect.filter(e=>e[0]==='size').length);
        const beforeDrag=await nativeUpdates();
        await page.mouse.down();
        await page.mouse.move(box.x+10,box.y-80,{steps:8});
        assert.equal(await nativeUpdates(),beforeDrag,'no native resizing while dragging');
        assert.equal((await locate('ingame-ui').boundingBox()).height,initial);
        assert.equal(await locate('#thr-canvas').isVisible(),true);
        assert.equal(await locate('#thr-guide').isVisible(),true);
        assert.match(await locate('#thr-guide').textContent(),/px/);
        if (auto) await locate('ingame-ui').screenshot({path:join(out,'cockpit-sizing.png')});
        await page.mouse.up();
        assert.equal(await nativeUpdates(),beforeDrag+1,'send exactly one new panel height on release');
        assert.equal(await locate('#thr-guide').isVisible(),false);
        assert.equal((await locate('ingame-ui').boundingBox()).height,initial-90);
        await page.mouse.down();
        await page.mouse.move(box.x+10,box.y-20,{steps:3});
        await page.keyboard.press('Escape');
        await page.mouse.up();
        assert.equal(await nativeUpdates(),beforeDrag+1,'Escape cancels the preview');
        assert.equal(await locate('#thr-guide').isVisible(),false);
        await click('#thr-toggle');
        assert.equal((await locate('ingame-ui').boundingBox()).height,card.height);
        await click('#thr-exit');
        assert.equal(await locate('ingame-ui').isVisible(),false);
        if (!auto) assert.ok(await page.evaluate(()=>window.calledClose));
        const count=await page.evaluate(()=>window.sent.length);
        await page.clock.fastForward(2500);
        assert.equal(await page.evaluate(()=>window.sent.length),count,'no polling after close');
    }
    assert.deepEqual(errors,[]);
    console.log('Panel interactions passed');
} finally { await browser.close(); }
