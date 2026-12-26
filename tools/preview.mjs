import fs from 'node:fs';
import { Simulator } from '../tests/simulator.mjs';
import { missed, touchdown } from '../tests/flights.mjs';
import { PreviewDrag } from '../tests/drag.mjs';

// Offline preview only. Feed the exact same toolbar UI with packets captured
// from the compiled module. This file and all demo data stay out of Community.
const sim = new Simulator();
touchdown(sim,{bounce:true,rate:284,distance:1345,reverse:true,zulu:25451});
sim.event('FlightLoaded');
missed(sim,{before:420,start:8.15,zulu:26562});
touchdown(sim,{rate:216,distance:1680,zulu:27600});
const state=sim.state();
const events={};
for (const row of state.list) events[row.id]=sim.ask('get '+row.id);
sim.close();

const read = path=>fs.readFileSync(new URL('../panel/'+path,import.meta.url),'utf8');
const frame = read('ThresholdLR.html').match(/<ingamepanel-threshold-lr>[\s\S]*<\/ingamepanel-threshold-lr>/)[0];
const demo = [
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Landing Rate · MSFS 2024</title>',
    '<style>',read('panel.css'),
    'body{margin:0;background:linear-gradient(162deg,#82a4c4,#c6dce8 53%,#8b958a 54%,#555d64);background-attachment:fixed;min-height:100vh;color:#d8e9f9;font:14px/1.5 "Segoe UI","Microsoft YaHei UI",sans-serif}',
    'main{padding:12px;max-width:900px} header{display:flex;align-items:center;justify-content:space-between;height:38px;padding:0 12px;background:#122436}',
    'header button{color:#91dbff;background:transparent;border:0;font-size:14px;cursor:pointer} header span{color:#a5c1d6;font-size:12px}',
    'ingamepanel-threshold-lr{display:block;max-width:100%}ingame-ui{display:flex;flex-direction:column;width:100%}',
    'ingame-ui.thr-icon-frame{position:fixed;left:0;top:50px}',
    '.panelInvisible{display:none} @media(max-width:480px){main{padding:4px}}',
    '</style></head><body><header><button id="demo-open">Landing Rate</button><span>Demo · Simulated data</span></header><main>',
    frame.replace(' panelInvisible',''),
    '</main><script>',
    'class TemplateElement extends HTMLElement {connectedCallback(){} disconnectedCallback(){}}',
    'window.DragDropHandler='+PreviewDrag.toString()+';',
    'function checkAutoload(){}',
    'const sampleState='+JSON.stringify(state)+';',
    'const sampleEvents='+JSON.stringify(events)+';',
    'function RegisterCommBusListener(connected){ setTimeout(connected,0); return {',
    '  on(name,handler){this[name]=handler;},unregister(){},',
    '  callWasm(name,command){',
    '    const [kind,value,popup,meters,replay]=command.split(" ");',
    '    if(kind==="config"){',
    '      sampleState.hz=Number(value);sampleState.actual=sampleState.hz;sampleState.popup=popup==="1";',
    '      sampleState.runwayMeters=meters==="1";sampleState.phase=replay==="1"?"replay":"ready";',
    '    }',
    '    const packets=kind==="get"?sampleEvents[value]:[sampleState];',
    '    packets.forEach(row=>setTimeout(()=>this.THRESHOLD_LR_RESPONSE_V1(JSON.stringify(row)),5));',
    '  }};',
    '}',
    'document.getElementById("demo-open").onclick=()=>document.querySelector("ingame-ui").classList.toggle("panelInvisible");',
    '</script>',
    ...['graphs.js','card.js','ui.js','bridge.js','host.js'].map(path=>'<script>\n'+read(path)+'\n</script>'),
    '</body></html>'
].join('\n');
const dir=new URL('../dist/',import.meta.url);
fs.mkdirSync(dir,{recursive:true});
fs.writeFileSync(new URL('Landing-Rate-Preview.html',dir),demo);
console.log('Built interactive preview using',state.list.length,'isolated approaches.');
