import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Simulator, at, nm, strip } from './simulator.mjs';
import { touchdown, missed, circuit } from './flights.mjs';

function near(a,b,tolerance) { assert.ok(Math.abs(a-b)<=tolerance, a+' not near '+b+' ± '+tolerance); }
const short = {start:.3, fps:50};

test('the SimConnect installation probe confirms a loaded module without exposing the logbook', () => {
  const sim=new Simulator();
  sim.event('Sim',0);
  assert.deepEqual(sim.ask('ping')[0],{name:'Landing Rate',version:'0.1.1',airportQuery:'icao',phase:'menu',hz:30,
    sim:1,columns:24,frames:0,runways:0,popupReady:0,popupShown:0,error:0});
  sim.close();
});

test('a full flight with no panel; on reopening: fresh normal latch, 8 NM, threshold, height and rollout', () => {
  const sim = new Simulator();
  touchdown(sim,{late:15});
  assert.equal(sim.messages.length,0,'no chart pages sent while closed');
  assert.equal(sim.popups.length,1);
  const card=sim.updates.at(-1);
  assert.equal(sim.popups[0].id,card.id);
  assert.deepEqual([card.rate,card.touches[0].g,card.wind,card.windFrom,card.beta],[-216,1.27,8,-40,-3.2]);
  assert.equal(card.touches[0].gs,128);
  assert.equal(card.touches[0].ias,131);
  assert.equal(card.touches[0].bank,.6);
  const state = sim.state();
  assert.equal(state.active,0);
  assert.equal(state.hz,30);
  assert.equal(state.runways,1);
  assert.equal(state.phase,'ready');
  const r = sim.record();
  assert.equal(r.kind,'landing');
  assert.equal(r.rwy,'18R');
  assert.equal(r.touches[0].source,'normal');
  assert.equal(r.slopePct,.60);
  assert.equal(r.rate,-216);
  assert.equal(r.touches[0].vs,-139,'different from world vertical speed on a slope');
  assert.equal(r.touches[0].g,1.27);
  near(r.touches[0].peakDelay,.06,.001);
  assert.ok(r.path.some(p=>p.g>1));
  assert.equal(r.touches[0].s,1680);
  assert.equal(r.touches[0].d,-6.2);
  assert.equal(r.touches[0].pitch,6.4);
  near(Math.hypot(r.path[0].s,r.path[0].d)/nm,8,.00002);
  const over=r.path.find(p=>p.s===0);
  near(over.h,56,.1);
  near(r.path.find(p=>p.t===0).h,0,.001);
  assert.ok(r.path.at(-1).s>6000);
  assert.equal(r.path.at(-1).h,0);
  assert.ok(r.samples>7950);
  assert.equal(state.storage,true);
  sim.close();
});

test('delayed airport data reprojects prebuffer; no fake 8 NM if spawned inside the gate', () => {
  const sim = new Simulator({defer:true});
  touchdown(sim,{onFrame:(s,x)=>{if(x>-4*nm) s.defer=false;}});
  const r=sim.record();
  near(Math.hypot(r.path[0].s,r.path[0].d)/nm,8,.00002);
  sim.event('FlightLoaded');
  touchdown(sim,short);
  near(-sim.record().path[0].s/nm,.3,.002);
  sim.close();
});

test('airport arriving after a bounce places both contact markers on the track, even at 1 Hz', () => {
  const sim=new Simulator({defer:true});
  sim.ask('hz 1');
  touchdown(sim,{...short,bounce:true,onFrame:(s,x,t)=>{ if(t>2.5) s.defer=false; }});
  const r=sim.record();
  assert.equal(r.rwy,'18R');
  assert.equal(r.touches.length,2);
  assert.ok(!('slopePct' in r),'1 Hz gives too few nearby surface samples');
  for (const td of r.touches) {
    const point=r.path.find(p=>p.t===td.t);
    assert.ok(point && point.h===0);
    near(td.s,point.s,.6);
    near(td.d,point.d,.1);
  }
  assert.equal(sim.popups.length,1);
  assert.equal(sim.popups[0].contacts,1);
  assert.equal(sim.updates.at(-1).contacts,2);
  assert.equal(sim.updates.at(-1).rwy,'18R');
  sim.close();
});

test('uphill and downhill clearance fit, no stale latch even when previous value is soft', () => {
  for (const slope of [.014,-.014,0]) {
    const sim = new Simulator();
    touchdown(sim,{...short,stable:true,old:-.4,fresh:false,slope});
    const c = sim.record().touches[0];
    assert.equal(c.source,'fit');
    near(c.rate,-216,1);
    near(c.vs,-216+60*slope*128*nm/3600,1);
    sim.close();
  }
});

test('slope follows the first touchdown surface, not the descent, rollout or later bounce', () => {
  for (const [slope,reverse] of [[.008,false],[-.008,true],[0,false]]) {
    const sim=new Simulator();
    for (let i=-240;i<360;i++) {
      const t=i/30, x=t*200;
      const h=t<0 ? -t*6 : t>.5 && t<2 ? 6*Math.sin((t-.5)*Math.PI/1.5) : 0;
      // Outside the local window, the grade changes sign and magnitude.
      const surface=5412+slope*Math.max(-130,Math.min(x,130))-.02*Math.max(0,x-130);
      sim.frame({dt:1/30,s:1250+x,h,surface,reverse,ground:h===0,vy:-6,normal:t<0?0:-4});
    }
    const report=sim.record();
    assert.equal(report.contacts,2);
    assert.equal(report.slopePct,slope*100);
    assert.equal(report.rate,-240);
    assert.equal(report.touches[0].vs,-360);
    sim.close();
  }
});

test('slope is omitted for a one-sided live report, a pavement step or a touchdown off the strip', () => {
  const sim=new Simulator();
  for (const mode of ['live','step','outside']) {
    sim.event('FlightLoaded');
    for (let i=-150;i<=75;i++) {
      const t=i/30;
      sim.frame({dt:1/30,s:950+t*205,d:mode==='outside'?108:0,h:t<0?-t*5:0,
        surface:mode==='step' && t>=0?12:10,normal:t<0?0:4});
      if (mode==='live' && i===0) break;
    }
    const r=sim.record();
    assert.equal(r.rwy,'18R');
    assert.equal(r.rate,-240);
    assert.ok(!('slopePct' in r),mode);
  }
  sim.close();
});

test('identical consecutive latch with fresh touchdown location; reject missing data rather than show world V/S', () => {
  const sim = new Simulator();
  touchdown(sim,{...short,old:-3.6});
  assert.equal(sim.record().touches[0].source,'normal');
  sim.event('FlightLoaded');
  touchdown(sim,{...short,stable:true,old:-3.6,fresh:false,fps:5});
  assert.equal(sim.record().rate,null);
  assert.equal(sim.record().touches[0].source,'none');
  sim.close();
});

test('missed approach after threshold, short circuit and new landing are disjoint, even inside 8 NM', () => {
  const sim = new Simulator();
  missed(sim,{before:900});
  const ga=sim.record();
  assert.equal(sim.popups.length,0);
  assert.equal(ga.kind,'missed');
  assert.ok(!('slopePct' in ga));
  assert.equal(ga.rate,null);
  assert.ok(ga.path.some(p=>p.s>1200&&p.h>55));
  circuit(sim);
  touchdown(sim,{start:2.255});
  const r=sim.record();
  assert.deepEqual(sim.state().list.map(x=>x.kind),['landing','missed']);
  assert.notEqual(r.id,ga.id);
  assert.deepEqual(sim.record(ga.id),ga);
  assert.ok(r.path.filter(p=>p.s>=0&&p.t<=0).every(p=>p.d<0));
  assert.ok(r.path.filter(p=>p.t>0).every(p=>p.h===0));
  assert.ok(r.path.every((p,i)=>!i||p.s>=r.path[i-1].s-.1));
  sim.close();
});

test('early missed approach separates without any over-runway trace', () => {
  const sim = new Simulator();
  missed(sim,{before:-1.2*nm});
  const r = sim.record();
  assert.equal(r.kind,'missed');
  assert.ok(r.path.every(p=>p.s<0));
  sim.close();
});

test('bounce retains first touchdown and shows airborne height again; touch-and-go cuts climb', () => {
  const sim = new Simulator();
  touchdown(sim,{...short,bounce:true});
  const r=sim.record();
  assert.equal(r.touches.length,2);
  assert.equal(sim.popups.length,1);
  assert.equal(sim.popups[0].contacts,1);
  const card=sim.updates.at(-1);
  assert.equal(card.contacts,2);
  assert.equal(card.rate,-216);
  assert.equal(card.touches[0].g,1.27);
  assert.equal(sim.updates.filter(c=>c.contacts===2).length,1,'Do not replace first-contact G with a later peak');
  assert.deepEqual(r.touches.map(t=>t.rate),[-216,-345]);
  assert.deepEqual(r.touches.map(t=>t.g),[1.27,1.46]);
  assert.equal(r.touches[1].t,2);
  assert.equal(r.rate,-216);
  assert.ok(r.path.some(p=>p.t>0&&p.h>5));
  sim.event('FlightLoaded');
  touchdown(sim,{...short,takeoff:true});
  const tg=sim.record();
  assert.equal(tg.kind,'touchgo');
  assert.ok(tg.path.every(p=>p.t<0||p.h===0));
  near(tg.path.at(-1).t,4,.05);
  sim.close();
});

test('one positive V/S sample over the runway survives chart downsampling without a bounce', () => {
  const sim=new Simulator();
  for (let i=-1100;i<400;++i) {
    const t=i/30;
    sim.frame({dt:1/30,s:3300+t*210,d:-6,h:t<0?-6*t:0,gs:124,ground:t>=0,
      vy:i===-443?1:i===-442?-9:t<0?-6:0,normal:t<0?0:-6,g:1});
  }
  const r=sim.record();
  assert.equal(r.touches.length,1);
  const vs=r.path.filter(p=>p.s>=0 && p.t<0).map(p=>p.vs);
  assert.equal(Math.max(...vs),60);
  assert.equal(Math.min(...vs),-540);
  sim.close();
});

test('a single noisy ground flag does not lose the delayed normal latch or peak G', () => {
  const sim=new Simulator();
  for (let i=-160;i<150;++i) {
    const t=i/50;
    sim.frame({dt:.02,s:1000+t*210,d:-6,h:i<0?-2*t:(i===1 ? .05 : 0),vy:i<0?-2:0,
      ground:i>=0 && i!==1,normal:i<3?0:4.3,g:i===1?2.5:i===4?1.58:1});
  }
  assert.equal(sim.popups.length,1);
  const [td]=sim.record().touches;
  assert.equal(sim.popups[0].contacts,1);
  assert.equal(td.rate,-258);
  assert.equal(td.source,'normal');
  assert.equal(td.g,1.58,'only ground readings contribute');
  near(td.peakDelay,.08,.001);
  sim.close();
});

test('1–30 Hz persisted, fractional cadence preserved, low FPS never upsampled; event detection independent', () => {
  for (const [hz,fps] of [[1,50],[7,50],[10,60],[15,30],[20,47],[25,60],[30,50],[30,18]]) {
    const sim=new Simulator();
    sim.ask('hz '+hz);
    sim.ask('hz 31');
    sim.ask('hz 0');
    assert.equal(sim.state().hz,hz);
    touchdown(sim,{...short,fps,late:3});
    const r=sim.record();
    assert.equal(r.rate,-216);
    const secs = r.path.at(-1).t-r.path[0].t;
    near(r.samples-1,secs*Math.min(hz,fps),4);
    sim.close();
    const reload = new Simulator({dir:sim.dir});
    assert.equal(reload.state().hz,hz);
    assert.deepEqual(reload.record(),r);
    reload.close();
  }
});

test('popup opens on the touchdown frame and updates the peak and delayed latch without reopening', () => {
  for (const hz of [1,30]) {
    const sim=new Simulator();
    sim.ask('hz '+hz);
    touchdown(sim,{...short,late:15,onFrame:(pilot,s,t)=>{
      assert.equal(pilot.popups.length,t<0?0:1);
      if (t===0) {
        const td=pilot.popups[0].touches[0];
        assert.equal(td.g,1);
        assert.equal(td.source,'fit','Never report a stale speed latch on the first frame');
        assert.equal(td.vs,-139);
      }
      if (t===.06) assert.equal(pilot.updates[0].touches[0].g,1.27);
      if (t===.30) assert.equal(pilot.updates.at(-1).rate,-216);
    }});
    const cards=sim.popups.concat(sim.updates);
    assert.deepEqual(cards.map(c=>[c.touches[0].source,c.touches[0].g]),
      [['fit',1],['fit',1.27],['normal',1.27]]);
    assert.ok(cards.every((c,i)=>c.id===cards[0].id && (!i || c.rev>cards[i-1].rev)));
    assert.equal(cards.at(-1).rate,sim.record().rate);
    sim.close();
  }
});

test('popup does not replay on restore, disabling it persists and never disables recording', () => {
  const sim=new Simulator();
  sim.ask('popup-ready');
  assert.equal(sim.ask('ping')[0].popupReady,1);
  touchdown(sim,short);
  sim.ask('popup-shown');
  assert.equal(sim.ask('ping')[0].popupShown,1);
  sim.ask('config 15 0');
  sim.close();
  const reload = new Simulator({dir:sim.dir});
  assert.equal(reload.state().popup,false);
  assert.equal(reload.state().hz,15);
  touchdown(reload,short);
  assert.equal(reload.state().list.length,2);
  assert.deepEqual(reload.popups,[]);
  assert.deepEqual(reload.updates,[]);
  reload.ask('config 30 1');
  reload.event('FlightLoaded');
  touchdown(reload,short);
  assert.equal(reload.popups.length,1);
  assert.equal(reload.record().touches[0].g,1.27);
  reload.close();
});

test('first-release files survive the added wind and sideslip fields without fake calm wind', () => {
  const sim=new Simulator();
  touchdown(sim,short);
  const td=sim.record();
  sim.close();
  const file=join(sim.dir,'threshold-1.dat');
  const bytes=readFileSync(file);
  assert.equal(bytes.readUInt32LE(0),0x32524854);
  // A v1 logbook file has no extra 12 bytes between summary and samples.
  bytes.writeUInt32LE(0x31524854,0);
  writeFileSync(file,Buffer.concat([bytes.subarray(0,636),bytes.subarray(648)]));
  writeFileSync(join(sim.dir,'threshold-hz.txt'),'12\n');
  const again=new Simulator({dir:sim.dir});
  const legacy=again.record(1);
  assert.deepEqual(legacy.touches,td.touches);
  assert.deepEqual(legacy.path,td.path);
  assert.equal(legacy.wind,undefined);
  assert.equal(again.state().hz,12);
  assert.equal(again.state().popup,true);
  assert.equal(again.state().runwayMeters,false);
  assert.equal(again.popups.length,0);
  again.close();
});

test('both displaced thresholds, reciprocal, primary L/R suffix, near date line', () => {
  const r = {...strip,lat:61,lon:-179.99,heading:90,primary:9,secondary:27,
             mainSuffix:1,otherSuffix:2,primaryOffset:300,secondaryOffset:125};
  for (const reverse of [false,true]) {
    const rw={...r,lon:reverse?179.94:-179.94};
    const sim=new Simulator({runways:[rw]});
    touchdown(sim,{...short,r:rw,reverse});
    const report=sim.record();
    assert.equal(report.rwy,reverse?'27R':'09L');
    near(report.length,(r.length-(reverse?125:300))/.3048,.6);
    near(report.touches[0].s,1680,1);
    near(report.touches[0].d,-6.2,1);
    sim.close();
  }
});

test('runway chosen at contact wins over initial parallel approach', () => {
  const displaced=at(strip.length/.3048/2,430);
  const other = {...strip,lat:displaced.lat,lon:displaced.lon,mainSuffix:1,otherSuffix:2};
  const sim=new Simulator({runways:[strip,other]});
  for (let n=0;n<120;n++) sim.frame({s:-2200+n*3,h:160,dt:.02});
  assert.equal(sim.record().rwy,'18R');
  for (let n=0;n<150;n++) sim.frame({s:-1840+n*4,d:n*430/150,h:155-n*.3,dt:.02});
  touchdown(sim,{...short,r:other,start:1240/nm});
  const report = sim.record();
  assert.equal(report.rwy,'18L');
  near(report.touches[0].d,-6.2,.3);
  assert.ok(report.path[0].d<-420);
  sim.close();
});

test('unavailable runway has no invented geometry and can still report a normal latch', () => {
  const sim = new Simulator({runways:[]});
  touchdown(sim,short);
  const report=sim.record();
  assert.equal(report.rate,-216);
  assert.equal(report.rwy,'');
  assert.ok(!('slopePct' in report));
  assert.equal(report.length,0);
  sim.close();
});

test('pause / slew / relocation / reload / taxi do not splice flights or create phantom landings', () => {
  const sim=new Simulator();
  for(let i=0;i<500;i++) sim.frame({dt:.02,s:-1300+i,h:70});
  const id=sim.state().active;
  const n=sim.record().samples;
  sim.event('Pause_EX1',4);
  for(let i=0;i<200;i++) sim.frame({dt:.1,s:-801,h:70});
  assert.equal(sim.state().phase,'paused');
  assert.equal(sim.record().samples,n);
  sim.event('Pause_EX1');
  sim.frame({s:-800,h:69}); sim.frame({s:-798,h:68});
  assert.equal(sim.state().active,id);
  sim.frame({s:500,h:0,gs:150,slew:true});
  sim.frame({s:500,h:0,gs:5});
  sim.event('PositionChanged');
  sim.event('FlightLoaded');
  for(let i=0;i<150;i++) sim.frame({s:500+i,h:0,gs:15});
  assert.equal(sim.state().list.length,0);
  sim.close();
});

test('runway units persist without changing samples, popup settings or a live report', () => {
  const original=new Simulator();
  original.close();
  writeFileSync(join(original.dir,'threshold-hz.txt'),'15 0\n');
  const sim=new Simulator({dir:original.dir});
  assert.deepEqual([sim.state().hz,sim.state().popup,sim.state().runwayMeters],[15,false,false]);
  touchdown(sim,{...short,stop:'air'});
  const before=sim.record(), actual=sim.state().actual;
  const [state]=sim.ask('config 15 0 1 0');
  assert.equal(state.runwayMeters,true);
  assert.equal(state.actual,actual);
  assert.deepEqual(sim.record(),before);
  sim.ask('config 12 1');
  sim.ask('hz 10');
  sim.ask('config 20 1 2 0');
  sim.close();
  const again=new Simulator({dir:sim.dir});
  assert.deepEqual([again.state().hz,again.state().popup,again.state().runwayMeters],[10,true,true]);
  again.close();
});

test('Replay mode blocks playback frames, contacts, notifications and writes across time jumps', () => {
  const sim=new Simulator();
  touchdown(sim,short);
  const saved=sim.record(), file=join(sim.dir,'threshold-1.dat');
  const bytes=readFileSync(file);
  sim.event('FlightLoaded');
  touchdown(sim,{...short,stop:'air'});
  assert.equal(sim.state().phase,'approach');
  const [paused]=sim.ask('config 30 1 0 1');
  assert.equal(paused.phase,'replay');
  assert.equal(paused.active,0);
  assert.equal(paused.total,1);
  assert.equal(paused.popup,true);
  const notifications=[sim.popups.length,sim.updates.length];
  const writes=sim.flog.length;
  sim.frame({time:1,h:0});
  for(const evt of ['FlightLoaded','PositionChanged','AircraftLoaded']) {
    sim.event(evt);
    touchdown(sim,{...short,bounce:true});
    missed(sim,{start:.25});
  }
  assert.equal(sim.flog.length,writes,'no playback writes');
  assert.deepEqual([sim.popups.length,sim.updates.length],notifications);
  assert.equal(sim.state().phase,'replay');
  assert.deepEqual(sim.record(),saved);
  assert.deepEqual(readFileSync(file),bytes);
  sim.ask('config 30 1 0 0');
  sim.frame({h:0,s:1250});
  assert.equal(sim.state().total,1,'the first frame after replay cannot be a new touchdown');
  touchdown(sim,{...short,rate:251});
  assert.equal(sim.state().total,2);
  assert.equal(sim.record().rate,-251);
  assert.equal(sim.popups.length,2);
  sim.close();
});

test('entering replay saves a real touchdown during rollout and restarting the module resumes recording', () => {
  const sim=new Simulator();
  touchdown(sim,{...short,stop:'checkpoint'});
  const real=sim.record();
  assert.equal(real.kind,'rollout');
  sim.ask('config 30 1 1 1');
  assert.equal(sim.record().kind,'landing');
  assert.deepEqual(sim.record().path,real.path);
  touchdown(sim,{...short,rate:400});
  sim.close();
  const again=new Simulator({dir:sim.dir});
  assert.notEqual(again.state().phase,'replay');
  assert.equal(again.state().runwayMeters,true);
  assert.equal(again.state().total,1);
  assert.equal(again.record().rate,real.rate);
  again.close();
});

test('checkpoint is readable before shutdown, older pages ignore partial writes', () => {
  const sim=new Simulator();
  touchdown(sim,{...short,stop:'checkpoint'});
  assert.equal(sim.state().phase,'rollout');
  const cp = new Simulator({dir:sim.dir});
  assert.equal(cp.record().kind,'landing');
  assert.equal(cp.record().rate,-216);
  cp.close();
  for (let i=0;i<10;i++) {
    sim.event('FlightLoaded');
    touchdown(sim,{...short,fps:20,rate:136+i});
  }
  sim.close();
  const file=join(sim.dir,'threshold-3.dat');
  const bytes=readFileSync(file);
  writeFileSync(file,bytes.subarray(0,bytes.length-2));
  const reload=new Simulator({dir:sim.dir});
  assert.equal(reload.state().total,10);
  assert.equal(reload.state().list.length,8);
  assert.deepEqual(reload.ask('history 8')[0].list.map(r=>r.id),[2,1]);
  assert.equal(reload.record().rate,-145);
  assert.deepEqual(reload.ask('get 3'),[{type:'unavailable',id:3}]);
  reload.close();
});

test('an old eight-slot ring grows to 100, pages newest first, then evicts only the oldest across ID gaps', () => {
  const first=new Simulator();
  touchdown(first,short);
  first.close();
  const file=slot=>join(first.dir,'threshold-'+slot+'.dat');
  const data=readFileSync(file(1));
  for(let id=93;id<=100;id++) {
    data.writeUInt32LE(id,8);
    writeFileSync(file(id%8),data);
  }
  const sim=new Simulator({dir:first.dir});
  assert.deepEqual(sim.state().list.map(r=>r.id),[100,99,98,97,96,95,94,93]);
  const oldest=sim.record(93);
  sim.ask('hz 1');
  for (let i=0;i<92;i++) {
    sim.event('FlightLoaded');
    if (i===10) {
      touchdown(sim,{...short,stop:'air'});
      sim.event('FlightLoaded'); // an abandoned approach leaves a gap in IDs
    }
    touchdown(sim,{...short,rate:121+i,fps:10});
  }
  assert.equal(sim.state().total,100);
  assert.deepEqual(sim.record(93),oldest);
  sim.close();
  const again=new Simulator({dir:first.dir});
  const ids=[];
  for(let offset=0;offset<100;offset+=8) {
    const [page]=again.ask('history '+offset);
    assert.equal(page.offset,offset);
    assert.equal(page.total,100);
    assert.ok(page.list.length<=8);
    ids.push(...page.list.map(r=>r.id));
  }
  assert.equal(ids.length,100);
  assert.ok(ids.every((id,i)=>!i || id<ids[i-1]));
  assert.deepEqual(ids.slice(-8),[100,99,98,97,96,95,94,93]);
  assert.deepEqual(again.record(93),oldest);
  assert.equal(again.record().rate,-212);
  again.ask('config 1 1 0 1');
  touchdown(again,short);
  assert.equal(again.state().oldest,93);
  again.ask('config 1 1 0 0');
  touchdown(again,{...short,rate:220,stop:'checkpoint'});
  assert.equal(again.state().oldest,94);
  assert.equal(again.state().total,100);
  again.close();
  const last=new Simulator({dir:first.dir});
  assert.equal(last.state().total,100);
  assert.equal(last.record().rate,-220);
  assert.equal(last.ask('get 93')[0].type,'unavailable');
  assert.equal(last.record(94).rate,oldest.rate);
  assert.deepEqual(last.ask('history 100')[0].list,[]);
  last.close();
});
