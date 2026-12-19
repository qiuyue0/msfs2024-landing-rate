(function () {
    'use strict';

    const NM = 1852 / .3048;
    const cyan = '#80ccff', green = '#85e2b4', amber = '#ffd18b', ink = '#ffffff';
    const grid = 'rgba(255,255,255,.23)', muted = '#f5f6f7', bg = '#242a31';
    const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
    const number = n => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const sign = n => n > 0 ? '+' + number(n) : number(n).replace('-', '−');
    const range = (start, end, step) => {
        const a = [];
        for (let x = start; x <= end + 1e-6; x += step) a.push(x);
        return a;
    };
    const scale = (a, b, x, y) => n => x + (n - a) / (b - a) * (y - x);
    function roundUp(x) {
        const m = Math.pow(10, Math.floor(Math.log(Math.max(1, x)) / Math.LN10));
        return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(v => v*m >= x) * m;
    }
    const extent = (points, get, initial) => points.reduce((v,p) => Math.max(v,get(p)),initial);
    // Label the actual far edge, not the last convenient multiple below it.
    function distanceTicks(min,max,width) {
        const count=clamp(Math.floor(width/63),2,9);
        const step=roundUp((max-min)/count);
        const ticks=range(Math.ceil(min/step)*step,max,step);
        if (ticks.length && (max-ticks[ticks.length-1])*width/(max-min)<53) ticks.pop();
        ticks.push(max);
        return ticks;
    }

    // Draw closures in panel pixels. MSFS can resize a floating window without
    // changing either the monitor size or the browser's CSS media queries.
    class Plot {
        constructor(canvas,uiScale=1) {
            const rect = canvas.getBoundingClientRect();
            const ratio = clamp(window.devicePixelRatio || 1, 1, 2);
            this.w = Math.max(1, rect.width/uiScale);
            this.h = Math.max(1, rect.height/uiScale);
            this.small = this.w < 435;
            this.size = this.small ? 13 : 14;
            const targetWidth = Math.round(rect.width*ratio), targetHeight = Math.round(rect.height*ratio);
            if (canvas.width !== targetWidth) canvas.width = targetWidth;
            if (canvas.height !== targetHeight) canvas.height = targetHeight;
            this.ctx = canvas.getContext('2d');
            this.ctx.setTransform(ratio*uiScale, 0, 0, ratio*uiScale, 0, 0);
            this.ctx.clearRect(0,0,this.w,this.h);
            this.ctx.lineJoin = 'round';
            this.ctx.lineCap = 'round';
        }
        rect(x,y,w,h,color) {
            this.ctx.fillStyle=color;
            this.ctx.fillRect(x,y,w,h);
        }
        line(x1,y1,x2,y2,color,width,dash) {
            const c = this.ctx;
            c.beginPath(); c.moveTo(x1,y1); c.lineTo(x2,y2);
            c.strokeStyle = color; c.lineWidth = width || 1;
            if (dash) c.setLineDash(dash);
            c.stroke();
            if (dash) c.setLineDash([]);
        }
        text(text,x,y,color,anchor,size,bold) {
            const c = this.ctx;
            c.fillStyle = color || muted;
            c.textAlign = anchor || 'left';
            c.textBaseline = 'middle';
            c.font = (bold ? '600 ' : '') + (size || this.size)
                + 'px "Roboto-Regular", "Segoe UI", Arial, NotoSansSC, "Microsoft YaHei UI", sans-serif';
            c.fillText(text,x,y);
        }
        dot(x,y,r,color,stroke) {
            const c = this.ctx;
            c.beginPath(); c.arc(x,y,r,0,2*Math.PI);
            c.fillStyle = color; c.fill();
            if (stroke) { c.lineWidth = 2; c.strokeStyle = stroke; c.stroke(); }
        }
        clip(l,t,r,b,draw) {
            const c=this.ctx;
            c.save(); c.beginPath(); c.rect(l,t,r-l,b-t); c.clip();
            draw();
            c.restore();
        }
        trace(points,x,y,color,width,floor,dash) {
            if (!points.length) return;
            const c = this.ctx;
            c.beginPath();
            c.moveTo(x(points[0]),y(points[0]));
            for (let i=1;i<points.length;i++) c.lineTo(x(points[i]),y(points[i]));
            c.strokeStyle=color; c.lineWidth=width;
            if (dash) c.setLineDash(dash);
            c.stroke();
            if (dash) c.setLineDash([]);
            if (floor !== undefined) {
                c.lineTo(x(points[points.length-1]),floor);
                c.lineTo(x(points[0]),floor);
                c.closePath();
                c.fillStyle='rgba(99,209,250,0.11)';
                c.fill();
            }
        }
        title(y,name,legends) {
            const inset=this.small?5:9;
            this.text(name,inset,y,ink,'left',this.small?14:16,true);
            let right = this.w-inset;
            for (let i=legends.length-1;i>=0;i--) {
                const item=legends[i];
                this.text(item[0],right,y,muted,'right');
                right -= this.ctx.measureText(item[0]).width + 8;
                if (item[2]==='dot') this.dot(right-5,y,4,item[1]);
                else this.line(right-14,y,right,y,item[1],2.4,item[2]);
                right -= 14+(this.small?9:20);
            }
        }
    }

    class Graph {
        constructor(plot, readout) {
            this.plot = plot;
            this.canvas = plot.querySelector('canvas');
            this.readout = readout;
            this.scale = 1;
            this.points = [];
            this.selected = -1;
            this.locked = false;
            this.frame = 0;
            const move = ev => {
                if (!this.points.length || !this.x) return;
                const rect=plot.getBoundingClientRect();
                const px=(ev.clientX-rect.left)/this.scale, py=(ev.clientY-rect.top)/this.scale;
                this.select(this.nearest(px,this.view==='runway' && py>=this.lowerStart));
            };
            plot.addEventListener('mousemove',ev => { if (!this.locked) move(ev); });
            plot.addEventListener('mouseleave',() => { if (!this.locked) this.reset(); });
            plot.addEventListener('click',ev => {
                const already = this.locked;
                this.locked=false;
                move(ev);
                this.locked=!already;
            });
            plot.addEventListener('keydown', ev => {
                if (!this.points.length) return;
                let target = this.selected;
                switch (ev.key) {
                    case 'ArrowLeft': target--; break;
                    case 'ArrowRight': target++; break;
                    case 'Home': target=0; break;
                    case 'End': target=this.points.length-1; break;
                    case 'Enter': case 'Escape': this.reset(); ev.preventDefault(); return;
                    default: return;
                }
                ev.preventDefault();
                this.locked = true;
                this.select(clamp(target,0,this.points.length-1));
            });
        }
        nearest(x,vertical=false) {
            let index=0, best=Infinity;
            const points=vertical?this.heightPoints:this.points;
            const pixel=vertical?this.airX:this.x;
            points.forEach((point,i) => {
                if (this.view==='runway' && point.s>(vertical?this.airMax:this.max)) return;
                const dist=Math.abs(pixel(point)-x);
                if (dist<best) { best=dist; index=i; }
            });
            return index;
        }
        select(index) {
            if (index === this.selected) return;
            this.selected=index;
            if (!this.frame) this.frame=requestAnimationFrame(() => { this.frame=0; this.draw(); });
        }
        reset() {
            this.locked=false;
            this.select(this.anchor);
        }
        jump(s) {
            this.locked = true;
            this.select(this.nearest(this.axis(s)));
        }
        set(record, view, zoom) {
            const approach = view==='approach';
            // Coherent can keep showing the old texture after a same-size
            // repaint, even though the labels and cursor state have changed.
            // Replace only the paint surface. The plot owns focus and input.
            if (view!==this.view || zoom!==this.zoom || record!==this.record)
                this.newSurface=true;
            const before = this.locked && this.record && this.record.id===record.id &&
                this.view===view && (!approach || this.zoom===zoom) && this.points[this.selected];
            this.view=view;
            this.record=record;
            this.zoom=zoom;
            this.locked=!!before;
            const td = record.touches[0];
            this.min = approach ? (zoom?-2:-8) : (td && td.s<0 ? Math.floor(td.s/100)*100:0);
            const last = record.touches[record.touches.length-1];
            const near = Math.max(3000,Math.ceil(((last?last.s:0)+750)/500)*500);
            this.max = approach ? 0 : (zoom ? Math.min(record.length,near) : record.length);
            this.u = approach ? p => p.s===0 ? 0 : -Math.sqrt(p.s*p.s+p.d*p.d)/NM : p => p.s;
            const track=record.path.filter(p => {
                if (approach && (p.s>0 || p.t>0)) return false;
                const x=this.u(p);
                return x>=this.min-.0001 && x<=(approach?0:record.length);
            });
            // Only the plan zooms. Derive the lower plot from the complete
            // runway track, including every rebound through the last contact.
            // Path time is rounded to centiseconds; contact time to milliseconds.
            // Stop the signed V/S trace at contact, before the ground samples.
            const rollout=!approach && last ? track.findIndex(p=>p.t>last.t+.006) : -1;
            this.airPoints=rollout<0?track:track.slice(0,rollout);
            const edge=this.airPoints[this.airPoints.length-1];
            this.focusTD=!!(!approach && last && edge && Math.abs(edge.t-last.t)<.006);
            this.airMax=record.length;
            this.heightPoints=this.airPoints;
            if (this.focusTD) {
                // Keep the last TD ~85% across the graph. Only measured AGL
                // continues; never extrapolate if the recording stopped early.
                const tail=clamp((edge.s-this.min)*.18,100,400);
                this.airMax=Math.min(record.length,Math.round((edge.s+tail)/100)*100);
                let end=this.airPoints.length;
                while (end<track.length && track[end].s<this.airMax) ++end;
                // One bracketing sample lets the clip reach the axis at low Hz.
                this.heightPoints=track.slice(0,end+1);
            }
            // Keep a common cursor index for both plots. Outside the lower
            // plot, discard only rollout points that the plan cannot show.
            this.points=!approach && zoom ? track.filter((p,i)=>i<this.airPoints.length || p.s<=this.max):track;
            this.anchor = this.points.length-1;
            if (!approach && td) {
                const match=this.points.findIndex(p=>p.t===0);
                if (match>=0) this.anchor=match;
            }
            this.selected = this.anchor;
            if (before && !approach && before.s>this.max && before.s>this.airMax) this.locked=false;
            if (this.locked && this.points.length) this.selected=clamp(this.points.indexOf(
                this.points.reduce((a,b)=>Math.abs(a.t-before.t)<Math.abs(b.t-before.t)?a:b)
            ),0,this.points.length-1);
            return this.points.length>0;
        }
        draw() {
            const a=this.view==='approach', points=this.points, current=points[this.selected];
            if (!current || !this.plot.clientWidth || !this.plot.clientHeight) return;
            if (this.newSurface) {
                const next=document.createElement('canvas');
                next.id='thr-canvas';
                next.setAttribute('aria-hidden','true');
                next.setAttribute('data-profile',a?(this.zoom?'approach-2':'approach-8'):
                    (this.zoom?'runway-zone':'runway-full'));
                this.plot.replaceChild(next,this.canvas);
                this.canvas=next;
                this.newSurface=false;
            }
            const p=new Plot(this.canvas,this.scale);
            const left=p.small?51:61, right=p.w-(p.small?42:50);
            const top=34, bottom=p.h-30;
            const gap=a?54:72;
            const split=top+(bottom-top-gap)*(a ? .56 : .42);
            const lower=split+gap;
            this.lowerStart=lower-28;
            const x=this.axis=scale(this.min,this.max,left,right);
            this.x=point=>x(this.u(point));
            const cursor=this.x(current);
            const ticks=a ? range(this.min,0,this.zoom ? .5 : p.w<470 ? 2 : 1) :
                distanceTicks(this.min,this.max,right-left);
            const airTicks=a?ticks:distanceTicks(this.min,this.airMax,right-left);
            const airAxis=a?x:scale(this.min,this.airMax,left,right);
            this.airX=point=>airAxis(point.s);
            const yLabel=(y,v,color=muted)=>p.text(v,left-7,y,color,'right');
            const yRight=(y,v,color=amber)=>p.text(v,right+7,y,color);
            const verticals = (y1,y2,vertical=false) => {
                const axis=vertical?airAxis:x;
                (vertical?airTicks:ticks).forEach(t=>p.line(axis(t),y1,axis(t),y2,grid));
            };
            const mark=(y1,y2,ys,at=cursor) => {
                p.line(at,y1,at,y2,'rgba(218,243,255,.85)',1,[3,4]);
                ys.forEach((y,i) => p.dot(at,clamp(y,y1,y2),4,i?amber:cyan,bg));
            };
            const layout={p,left,right,top,bottom,split,lower,x,airAxis,current,yLabel,yRight,verticals,mark};
            if (a) this.approach(layout);
            else this.runway(layout);
            const axisLabels=(levels,map,y)=>{
                levels.forEach(t=>{
                    const value=a?String(Math.abs(t)):number(t);
                    p.line(map(t),y,map(t),y+4,grid);
                    p.text(value,map(t),y+17,muted,'center');
                });
                p.text(a?'NM':'ft',p.w-5,y+17,muted,'right');
            };
            if (!a) axisLabels(ticks,x,split);
            axisLabels(airTicks,airAxis,bottom);
            const node=this.plot;
            node.setAttribute('aria-valuemin','0');
            node.setAttribute('aria-valuemax',String(points.length-1));
            node.setAttribute('aria-valuenow',String(this.selected));
            const text=this.readout(current,a,this.record);
            node.setAttribute('aria-valuetext',text);
        }
        runway(layout) {
            const {p,left,right,top,bottom,split,lower,x,airAxis,current,yLabel,yRight,verticals,mark}=layout;
            const {width,length,touches}=this.record;
            const points=this.points;
            const half=width/2;
            const limit=extent(points,v=>Math.abs(v.d),half)*1.17;
            const y=scale(-limit,limit,top,split);
            const tdEnd=Math.min(3000,length/3);
            const from=x(0), end=x(length), roadWidth=end-from;
            const runwayTop=y(-half), runwayBottom=y(half), centre=y(0);
            const strip=runwayBottom-runwayTop;
            const legends=[['Track',cyan]];
            if (!this.zoom && p.w>420) legends.push(['TDZ','#8cc6b7']);
            if (touches.length) legends.push(['TD',green,'dot']);
            p.title(13,'Plan · ft',legends);
            verticals(top,split);
            p.clip(left,top,right,split,()=>{
                p.rect(from,runwayTop,roadWidth,strip,'#293e50');
                p.rect(from,runwayTop,x(tdEnd)-from,strip,'#20423f');
                p.line(from,runwayTop,end,runwayTop,'#9bb4bf',1.2);
                p.line(from,runwayBottom,end,runwayBottom,'#9bb4bf',1.2);
                p.line(from,runwayTop,from,runwayBottom,'#c5d2db',2);
                p.line(end,runwayTop,end,runwayBottom,'#c5d2db',2);
                p.line(from,centre,end,centre,'#abc1cb',1.4,[12,10]);
                // Stylised threshold bars and paired aiming marks, not scenery geometry.
                const stripe=clamp(roadWidth*.012,5,22);
                for (let i=0;i<10;i++) {
                    const cy=centre+((i<5?i-5.5:i-3.5)*strip/13);
                    p.rect(from+4,cy-stripe*.045,stripe,Math.max(1,strip/28),'#b2c8cd');
                    p.rect(end-4-stripe,cy-stripe*.045,stripe,Math.max(1,strip/28),'#94a9bc');
                }
                const aim=x(Math.min(1312,length*.16));
                [-1,1].forEach(q=>{
                    p.rect(aim,centre+q*strip*.26-strip*.042,clamp(roadWidth*.014,6,27),strip*.084,'#bcd3d9');
                });
                const lane=point=>y(point.d);
                p.trace(points,this.x,lane,'#101c28',5);
                p.trace(points,this.x,lane,cyan,2.6);
            });
            yLabel(runwayTop,'L '+Math.round(half));
            yLabel(centre,'CL');
            yLabel(runwayBottom,'R '+Math.round(half));
            if (current.s<=this.max) mark(top,split,[y(current.d)]);
            touches.forEach(t=>{
                if (t.s<this.min || t.s>this.max) return;
                p.dot(x(t.s),y(t.d),7,bg);
                p.dot(x(t.s),y(t.d),5.3,green,'#defff4');
            });

            const air=this.airPoints;
            const heading=this.focusTD?'THR → TD'+(touches.length>1?' #'+touches.length:''):'Vertical';
            p.title(lower-25,heading,[[p.small?'V/S · fpm':'ABS V/S · fpm',amber,[4,3]],['AGL · ft',cyan]]);
            const heightTop=roundUp(extent(air,v=>v.h,5)/3)*3;
            const speed=v=>{
                const contact=touches.find(c=>Math.abs(v.t-c.t)<.006);
                return contact ? contact.vs : v.vs;
            };
            const pos=extent(air,speed,0), neg=extent(air,v=>-speed(v),0);
            // Steeper descent is higher on the plot. Keep the true signed
            // values: an upward rebound continues below the zero fpm line.
            const sinkSteps=pos===0 ? 3 : neg===0 ? 0 : neg>=pos ? 2 : 1;
            const riseSteps=3-sinkSteps;
            const vStep=roundUp(Math.max(50,sinkSteps?neg/sinkSteps:0,riseSteps?pos/riseSteps:0));
            const height=scale(0,heightTop,bottom,lower);
            const vertical=scale(-sinkSteps*vStep,riseSteps*vStep,lower,bottom);
            verticals(lower,bottom,true);
            for (let i=0;i<=3;i++) {
                const level=i*heightTop/3;
                p.line(left,height(level),right,height(level),i?grid:'#bdcdd8');
                yLabel(height(level),sign((riseSteps-i)*vStep),amber);
                yRight(height(level),number(level),cyan);
            }
            p.clip(left,lower-2,right,bottom+2,()=>{
                p.trace(this.heightPoints,this.airX,v=>height(v.h),cyan,2.6,bottom);
                p.trace(air,this.airX,v=>vertical(speed(v)),amber,1.9,undefined,[5,4]);
            });
            if (this.selected<this.heightPoints.length && current.s<=this.airMax) {
                const values=[height(current.h)];
                if (this.selected<air.length) values.push(vertical(speed(current)));
                mark(lower,bottom,values,this.airX(current));
            }
            touches.forEach(t=>{
                if (t.s>=this.min && t.s<=this.airMax+.5) p.dot(airAxis(Math.min(t.s,this.airMax)),bottom,4.5,green,bg);
            });
        }
        approach(layout) {
            const {p,left,right,top,bottom,split,lower,x,current,yLabel,yRight,verticals,mark}=layout;
            const pts=this.points, altitude=v=>v.msl-this.record.elevation;
            const glide=u=>50-u*NM*Math.tan(3*Math.PI/180);
            const topH=roundUp(extent(pts,altitude,glide(this.min))/3)*3;
            const gsMin=Math.max(0,Math.floor((Math.min.apply(null,pts.map(v=>v.gs))-5)/10)*10);
            const gsStep=roundUp((extent(pts,v=>v.gs,gsMin)+5-gsMin)/3);
            const alt=scale(0,topH,split,top), gs=scale(gsMin,gsMin+3*gsStep,split,top);
            p.title(13,p.small?'Ht · ft':'Ht above THR · ft',
                [[p.small?'3°':'3° ref','#e1e9f0',[4,3]],['Ht',cyan],['GS · kt',amber]]);
            verticals(top,split);
            for(let i=0;i<=3;i++) {
                const value=i*topH/3;
                p.line(left,alt(value),right,alt(value),grid);
                yLabel(alt(value),number(value));
                yRight(alt(value),number(gsMin+i*gsStep));
            }
            p.clip(left,top-2,right,split+2,()=>{
                p.line(left,alt(glide(this.min)),right,alt(50),'#e1e9f0',1.6,[5,5]);
                p.trace(pts,this.x,v=>alt(altitude(v)),cyan,2.6,split);
                p.trace(pts,this.x,v=>gs(v.gs),amber,2);
            });
            mark(top,split,[alt(altitude(current)),gs(current.gs)]);

            p.title(split+29,'CL offset · ft',[['±2.5°','#c8d6e4',[4,4]],['Track',cyan]]);
            const limit=roundUp(extent(pts,v=>Math.abs(v.d)*1.15,40));
            const y=scale(-limit,limit,lower,bottom);
            verticals(lower,bottom);
            [-limit,0,limit].forEach(v=>{
                yLabel(y(v),v===0?'CL':(v<0?'L ':'R ')+number(Math.abs(v)));
                p.line(left,y(v),right,y(v),v?grid:'#8ea5bc',1,v?null:[7,5]);
            });
            p.clip(left,lower,right,bottom,()=>{
                const bound=-this.min*NM*Math.tan(2.5*Math.PI/180);
                [1,-1].forEach(k=>p.line(left,y(k*bound),right,y(0),'#c8d6e4',1.25,[4,4]));
                p.trace(pts,this.x,v=>y(v.d),cyan,2.6);
            });
            mark(lower,bottom,[y(current.d)]);
        }

        static loads(canvas,record,scaleFactor) {
            if (!canvas || !canvas.clientWidth) return;
            const p = new Plot(canvas,scaleFactor), c = record.touches[0];
            const end = record.touches.length>1 ? 3.5 : 1.5;
            const series=record.path.filter(v=>v.t>=-1 && v.t<=end).map(v=>({t:v.t,g:v.g}));
            // A peak is a per-frame event, including at low logging rates.
            const peaks = record.touches.map(t=>({t:t.t+t.peakDelay,g:t.g})).filter(v=>v.t<=end);
            peaks.forEach(peak=>series.push(peak));
            series.sort((a,b)=>a.t-b.t);
            if (!series.length) return;
            const min=Math.min(.9,Math.floor(Math.min.apply(null,series.map(v=>v.g))*10)/10);
            const max=Math.max(1.2,Math.ceil(extent(series,v=>v.g,1)*10)/10);
            const left=38,right=p.w-15, top=37,bottom=p.h-26;
            const x=scale(-1,end,left,right),y=scale(min,max,bottom,top);
            p.title(12,'Load · G',[[c.g.toFixed(2)+' G  1st peak',green,'dot']]);
            [min,1,max].forEach(level=>{
                p.line(left,y(level),right,y(level),level===1?'#7993aa':grid,1,level===1?[4,4]:null);
                p.text(level.toFixed(1),left-7,y(level),muted,'right');
            });
            range(-1,end,p.w<420&&end>2?1:.5).forEach(t=>{
                p.line(x(t),top,x(t),bottom,t===0?'#a4bece':grid);
                p.text(t===0?'TD':t.toFixed(1)+'s',x(t),bottom+15,muted,'center',12);
            });
            p.trace(series,v=>x(v.t),v=>y(v.g),cyan,2.2,bottom);
            peaks.forEach(v=>p.dot(x(v.t),y(v.g),4.6,green,bg));
        }
    }
    window.ThresholdLRGraph=Graph;
})();
