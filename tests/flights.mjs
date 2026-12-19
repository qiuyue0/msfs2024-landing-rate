import { strip, at, nm } from './simulator.mjs';

// Synthetic flights in local runway coordinates. "surface" is independent of
// aircraft altitude so uphill/downhill tests have known analytic closure rates.
export function touchdown(sim, options = {}) {
  const { r=strip, reverse=false, fps=50, start=8.12, distance=1680, rate=216, slope=.006,
    late=2, old=6.35, fresh=true, bounce=false, takeoff=false, offset=-6.2,
    zulu=27600, finalSpeed=128, stable=false, stop='exit', onFrame } = options;
  const speed = finalSpeed*nm/3600, dt=1/fps;
  const h0 = 56, b = h0 - rate/60*distance/speed;
  const curve = (2*h0 - rate/60*distance/speed)/distance;
  const count = Math.round((start*nm+distance)/speed*fps);
  const tdPos = at(distance,offset,r,reverse);
  const datum = s => r.elevation + slope*Math.max(-600,s);
  function lateral(s) {
    if (s < 0) {
      const a = -s/nm;
      return offset + Math.sin(a*3.1)*a*21 + Math.sin(a*1.2)*a*14 - Math.max(0,a-6)**2*110;
    }
    if (s<distance) return offset-9*Math.sin(Math.PI*s/distance);
    const x = (s-distance)/4200;
    return offset+8*Math.sin(x*5)+x*10 - 800*Math.max(0,x-.74)**2;
  }
  for (let i=-count; i<0; i++) {
    const t = i*dt;
    const s = distance + speed*t, x = s/distance, a = Math.max(0,-s/nm);
    const d = stable ? offset : lateral(s);
    const noise = a*9*Math.sin(a*2.9) - a*a*1.2*Math.cos(a*1.4);
    const h = stable ? -t*rate/60 :
      s<0 ? h0 - curve*s + noise : Math.max(0,(1-x)*(h0-b*x));
    const vy = (s >= -600 ? slope*speed : 0) + (stable ? -rate/60 :
        s<0 ? -curve*speed : -(h0+b-2*b*x)*speed/distance);
    const gs = finalSpeed + a*5.8+Math.sin(a*4)*1.8+Math.max(0,-t)*.004;
    sim.frame({dt,s,d,h,gs,ias:gs+2.7+Math.sin(t*.23),pitch:2.2+.22*Math.sin(t*.27)+4.2*Math.max(0,x),
      surface:datum(s),vy,normal:old,zulu:zulu+t,r,reverse});
    if (onFrame) onFrame(sim,s,t);
  }
  if (stop==='air') return;
  for (let i=0; i<fps*60; i++) {
    const t = i*dt;
    const gs = takeoff ? finalSpeed + t*.5 : Math.max(10, finalSpeed - t*2.8);
    const s = distance + t*(finalSpeed+gs)*.5*nm/3600;
    const d = stable ? offset : lateral(s);
    const rebounding = bounce && t>.5 && t<2;
    const depart = takeoff && t>4;
    const h = rebounding ? 5.5*Math.sin((t-.5)*Math.PI/1.5) : depart ? (t-4)*18 : 0;
    const vy = rebounding ? 11.52*Math.cos((t-.5)*Math.PI/1.5) : depart ? 18 : slope*gs*nm/3600;
    const latch = fresh && i>=late;
    const normal = bounce && t>=2.1 ? -5.75 : latch ? -rate/60 : old;
    sim.frame({dt,s,d,h,gs,ias:gs+2.7,pitch:Math.max(.2,6.4-t*1.15),bank:.6,
      surface:datum(s),vy,normal,g:(i===3 ? 1.27 : bounce && i===2*fps+3 ? 1.46 : 1),
      tdLat:latch?tdPos.lat:0,tdLon:latch?tdPos.lon:0,zulu:zulu+t,r,reverse});
    if (onFrame) onFrame(sim,s,t);
    if (stop==='ground' || (stop==='checkpoint' && t>2.2)) break;
    if (takeoff && t>8) break;
  }
}

export function missed(sim,{ before=-3, start=2.6, zulu=26200, d=26, fps=50 } = {}) {
  const speed = 225;
  const count = Math.round((start*nm+before)/speed*fps);
  for(let i=-count;i<=fps*8;i++){
    const t=i/fps, s = before+t*speed;
    const h = 42 + Math.max(0,-before)*.052 + (t<0 ? -t*10.5 : t*18);
    sim.frame({dt:1/fps,s,d,h,vy:t<0?-10.5:18,gs:133,pitch:t<0?3:10,zulu:zulu+t});
  }
}

// An outbound circuit and a second approach entirely within the same 8 NM ring.
export function circuit(sim) {
  const dt=.1;
  for (let i=0; i<1200; ++i) {
    const f=i/1199;
    sim.frame({dt,s:2700-f*2.7*nm,d:26+Math.sin(f*Math.PI)*6000,
      track:0,h:180+f*550,vy:4.6,gs:115});
  }
}
