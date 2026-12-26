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
        const m = Math.pow(10, Math.floor(Math.log(Math.max(1e-8, x)) / Math.LN10));
        return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(v => v*m >= x) * m;
    }
    const extent = (points, get, initial) => points.reduce((v,p) => Math.max(v,get(p)),initial);
    // Label the actual far edge, not the last convenient multiple below it.
    function distanceTicks(axis,width,factor) {
        // Choose round steps in the displayed unit, then put the ticks back
        // in feet so all geometry, mouse coordinates and zoom stay unchanged.
        const min=axis.start*factor, max=axis.end*factor;
        const count=clamp(Math.floor(width/63),2,9);
        const step=roundUp((max-min)/count);
        const ticks=range(Math.ceil(min/step)*step,max,step);
        if (ticks.length && (max-ticks[ticks.length-1])*width/(max-min)<53) ticks.pop();
        ticks.push(max);
        return ticks.map(t=>t/factor);
    }
    function detailTicks(axis,width) {
        const step=roundUp(axis.span/clamp(Math.floor(width/58),2,8));
        return range(Math.ceil((axis.start-1e-7)/step)*step,axis.end,step)
            .map(v=>Number(v.toFixed(4)));
    }
    // Scale the ordinates to the visible data, but retain the full sequence
    // for drawing. Clipping includes line segments that straddle either edge.
    function visible(points,axis,position) {
        if (axis.factor===1) return points;
        // At low sample rates a steep segment can pass through the whole
        // window. Include its endpoints when computing the vertical scale.
        const slice=[];
        let prev;
        points.forEach((p,i)=>{
            const x=position(p);
            if (i && Math.max(prev,x)>=axis.start && Math.min(prev,x)<=axis.end) {
                if (slice[slice.length-1]!==points[i-1]) slice.push(points[i-1]);
                slice.push(p);
            } else if (axis.contains(x)) slice.push(p);
            prev=x;
        });
        return slice.length?slice:points;
    }

    // Distances and seconds stay in native units. Only the visible interval
    // changes; the log, contact events and keyboard sample index do not.
    const maxZoom=16;
    class WindowX {
        bounds(min,max) {
            if (this.min===min && this.max===max) return;
            this.min=min; this.max=max;
            this.fit();
        }
        fit() { this.factor=1; this.start=this.min; this.end=this.max; }
        get span() { return this.end-this.start; }
        contains(x) { return x>=this.start-1e-6 && x<=this.end+1e-6; }
        move(start) {
            const width=(this.max-this.min)/this.factor;
            this.start=clamp(start,this.min,this.max-width);
            this.end=this.start+width;
        }
        magnify(by,ratio) {
            const anchor=this.start+ratio*this.span;
            const factor=clamp(this.factor*by,1,maxZoom);
            if (Math.abs(this.factor-factor)<1e-6) return;
            if (factor<1.001) { this.fit(); return; }
            this.factor=factor;
            this.move(anchor-ratio*(this.max-this.min)/factor);
        }
        reveal(x) {
            if (this.factor>1 && !this.contains(x) && x>=this.min && x<=this.max) {
                this.move(x-this.span/2);
                return true;
            }
            return false;
        }
    }

    // The stable wrappers own input, even when Coherent needs a fresh canvas.
    // Linked traces share one WindowX. On Full RWY the wheel and drag operate
    // on just the plot under the mouse; the toolbar operates on both.
    class Navigation {
        constructor(node,tools,changed) {
            this.node=node;
            this.tools=tools;
            this.changed=changed;
            const control=(name,label,path,by)=>{
                const b=document.createElement('button');
                b.type='button';
                b.setAttribute('data-zoom',name);
                b.setAttribute('aria-label',label);
                b.title=label;
                b.innerHTML='<svg viewBox="0 0 20 20" aria-hidden="true"><path d="'+path+'"/></svg>'+
                    (name==='reset'?'<span>Reset</span>':'');
                // A native panel may swallow the click after a press. Act once
                // on primary down; keep click-only keyboard/pad activation.
                let pressed=false;
                b.addEventListener('mousedown',e=>{
                    if ((e.button!==0 && e.which!==1) || b.disabled) return;
                    e.stopPropagation();
                    pressed=true;
                    this.adjust(by);
                });
                b.addEventListener('click',e=>{
                    e.stopPropagation();
                    if (!pressed && !b.disabled) this.adjust(by);
                    pressed=false;
                });
                b.addEventListener('keydown',()=>{pressed=false;});
                b.addEventListener('mouseleave',()=>{pressed=false;});
                tools.appendChild(b);
                return b;
            };
            this.minus=control('out','Zoom out (−)','M4 10h12',.5);
            this.plus=control('in','Zoom in (+)','M4 10h12M10 4v12',2);
            this.reset=control('reset','Reset zoom (0)','M3 3v5h5M3 8a7 7 0 1 1 0 5',0);
            const wheel=e=>{
                const dy=e.deltaY || -e.wheelDelta;
                if (!this.first || !dy) return;
                e.preventDefault(); e.stopPropagation();
                const amount=clamp((e.deltaMode ? dy*35 : dy)/100,-1,1);
                this.adjust(Math.pow(2,-amount),e);
            };
            node.addEventListener('wheel',wheel,{passive:false});
            if (!('onwheel' in node)) node.addEventListener('mousewheel',wheel);
            node.addEventListener('dblclick',e=>{
                e.preventDefault(); e.stopPropagation();
                this.adjust(0,e);
            });
            node.addEventListener('keydown',e=>{
                if (e.ctrlKey || e.metaKey || e.altKey) return;
                let by;
                if (e.key==='+' || e.key==='=') by=2;
                else if (e.key==='-' || e.key==='_') by=.5;
                else if (e.key==='0') by=0;
                else return;
                e.stopPropagation(); e.preventDefault();
                this.adjust(by);
            });
            node.addEventListener('mousedown',e=>this.begin(e));
        }
        bind(first,second,focus,left,right,split,scale) {
            this.first=first; this.second=second;
            this.focus=focus; this.split=split*scale;
            this.left=left*scale; this.width=(right-left)*scale;
            this.ranges=first===second?[first]:[first,second];
            const zoomed=this.ranges.some(w=>w.factor>1);
            this.node.classList.toggle('thr-zoomed',zoomed);
            this.minus.disabled=this.reset.disabled=!zoomed;
            this.plus.disabled=this.ranges.every(w=>w.factor>=maxZoom);
        }
        target(e) {
            return e.clientY-this.node.getBoundingClientRect().top>=this.split?this.second:this.first;
        }
        adjust(by,e) {
            if (!this.first || this.moving) return;
            const targets=e?[this.target(e)]:this.ranges;
            const rect=this.node.getBoundingClientRect();
            let changed=false;
            targets.forEach(w=>{
                const old=w.factor;
                const ratio=e?clamp((e.clientX-rect.left-this.left)/this.width,0,1):
                    w.contains(this.focus)?(this.focus-w.start)/w.span:.5;
                if (by) w.magnify(by,ratio);
                else w.fit();
                if (w.factor!==old) changed=true;
            });
            if (changed) this.changed(!by);
        }
        begin(e) {
            if ((e.button!==0 && e.which!==1) || !this.first) return;
            this.stop();
            this.dragged=false;
            const axis=this.target(e);
            if (axis.factor===1) return;
            e.stopPropagation();
            const x=e.clientX, start=axis.start, unit=axis.span/this.width;
            this.moving=ev=>{
                const delta=ev.clientX-x;
                if (!this.dragged && Math.abs(delta)<4) return;
                this.dragged=true;
                this.node.classList.add('thr-panning');
                const old=axis.start;
                axis.move(start-delta*unit);
                if (axis.start!==old) this.changed();
            };
            this.finish=()=>this.stop();
            window.addEventListener('mousemove',this.moving,true);
            window.addEventListener('mouseup',this.finish,true);
            window.addEventListener('blur',this.finish);
        }
        stop() {
            if (!this.moving) return;
            window.removeEventListener('mousemove',this.moving,true);
            window.removeEventListener('mouseup',this.finish,true);
            window.removeEventListener('blur',this.finish);
            this.moving=null;
            this.node.classList.remove('thr-panning');
        }
    }

    class Surface {
        constructor(plot,tools) {
            this.plot=plot;
            this.canvas=plot.querySelector('canvas');
            this.scale=1;
            this.frame=0;
            this.nav=new Navigation(plot,tools,reset=>{
                if (reset && this.onReset) this.onReset();
                this.queue();
            });
        }
        queue() {
            this.newSurface=true;
            if (!this.frame) this.frame=requestAnimationFrame(()=>{ this.frame=0; this.draw(); });
        }
        paint(profile) {
            if (this.newSurface) {
                const next=document.createElement('canvas');
                next.id=this.canvas.id;
                next.setAttribute('aria-hidden','true');
                next.setAttribute('data-profile',profile);
                this.plot.replaceChild(next,this.canvas);
                this.canvas=next;
                this.newSurface=false;
            }
            return new Plot(this.canvas,this.scale);
        }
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
        title(y,name,legends,axis,reserve=0) {
            const inset=this.small?5:9;
            this.text(name,inset,y,ink,'left',this.small?14:16,true);
            const after=inset+this.ctx.measureText(name).width+10;
            let right = this.w-inset-reserve;
            for (let i=legends.length-1;i>=0;i--) {
                const item=legends[i];
                this.text(item[0],right,y,muted,'right');
                right -= this.ctx.measureText(item[0]).width + 8;
                if (item[2]==='dot') this.dot(right-5,y,4,item[1]);
                else this.line(right-14,y,right,y,item[1],2.4,item[2]);
                right -= 14+(this.small?9:20);
            }
            if (axis.factor>1 && after+38<right+6)
                this.text(Number(axis.factor.toFixed(1))+'×',after,y,cyan,'left',this.size,true);
        }
    }

    class Graph extends Surface {
        constructor(plot, tools, readout) {
            super(plot,tools);
            this.readout = readout;
            this.zone=new WindowX();
            this.full=new WindowX();
            this.final=new WindowX();
            // Coherent may cache a same-size canvas. Move the crosshairs in
            // the DOM with the readout instead of repainting both traces.
            this.guides=[0,1].map(()=>{
                const guide=document.createElement('div');
                guide.className='thr-sample';
                guide.setAttribute('aria-hidden','true');
                guide.hidden=true;
                guide.innerHTML='<i></i><i></i>';
                plot.appendChild(guide);
                return guide;
            });
            this.points = [];
            this.selected = -1;
            this.locked = false;
            this.onReset=()=>{ if (!this.locked) this.select(this.anchor); };
            const move = ev => {
                if (!this.points.length || !this.x) return;
                const rect=plot.getBoundingClientRect();
                const px=(ev.clientX-rect.left)/this.scale, py=(ev.clientY-rect.top)/this.scale;
                this.select(this.nearest(px,this.view==='runway' && py>=this.lowerStart));
            };
            plot.addEventListener('mousemove',ev => { if (!this.locked && !this.nav.moving) move(ev); });
            plot.addEventListener('mouseleave',() => {
                if (!this.locked && !this.nav.moving && this.upper && this.upper.factor===1 && this.lower.factor===1)
                    this.reset();
            });
            plot.addEventListener('click',ev => {
                if (this.nav.dragged || ev.detail>1) return;
                const already = this.locked;
                this.locked=false;
                move(ev);
                this.locked=!already;
            });
            // A double-click also delivered a first click. Do not leave a
            // pinned crosshair or pan the other plot when resetting one axis.
            plot.addEventListener('dblclick',()=>{
                this.locked=false;
                this.select(this.anchor);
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
                this.select(clamp(target,0,this.points.length-1),true);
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
        select(index,reveal=false) {
            if (reveal && this.points[index]) {
                const value=this.u(this.points[index]);
                const moved=this.upper.reveal(value);
                if (this.lower.reveal(value) || moved) this.queue();
            }
            if (index === this.selected) return;
            this.selected=index;
            if (!this.newSurface) this.moveCursor();
        }
        moveCursor() {
            const current=this.points[this.selected];
            if (!current || !this.place) return;
            this.nav.focus=this.u(current);
            this.place(current);
            this.plot.setAttribute('aria-valuenow',String(this.selected));
            this.plot.setAttribute('aria-valuetext',this.readout(current,this.view==='approach',this.record));
        }
        reset() {
            this.locked=false;
            this.select(this.anchor,true);
        }
        jump(s) {
            this.locked = true;
            this.select(this.nearest(this.axis(s)),true);
        }
        set(record, view, zoom, distance=this.distance) {
            const approach = view==='approach';
            // Coherent can keep showing the old texture after a same-size
            // repaint, even though the labels and cursor state have changed.
            // Replace only the paint surface. The plot owns focus and input.
            const same=view===this.view && zoom===this.zoom && record===this.record;
            if (!same || this.distance!==distance) this.newSurface=true;
            this.distance=distance;
            if (same) return this.points.length>0;
            const fresh=!this.record || this.record.id!==record.id;
            if (fresh || view!==this.view || zoom!==this.zoom) this.nav.stop();
            if (fresh) {
                this.zone.fit(); this.full.fit(); this.final.fit();
            } else if (!approach && view===this.view && zoom!==this.zoom) {
                // An explicit Full RWY choice restores the entire plan.
                // The vertical window belongs to TD zone and stays put.
                this.full.fit();
            }
            const before = this.locked && this.record && this.record.id===record.id &&
                this.view===view && (!approach || this.zoom===zoom) && this.points[this.selected];
            this.view=view;
            this.record=record;
            this.zoom=zoom;
            this.locked=!!before;
            const td = record.touches[0];
            this.min = approach ? (zoom?-2:-8) : (td && td.s<0 ? Math.floor(td.s/100)*100:0);
            const last = record.touches[record.touches.length-1];
            this.u = approach ? p => p.s===0 ? 0 : -Math.sqrt(p.s*p.s+p.d*p.d)/NM : p => p.s;
            const track=record.path.filter(p => {
                if (approach && (p.s>0 || p.t>0)) return false;
                const x=this.u(p);
                return x>=this.min-.0001 && x<=(approach?0:record.length);
            });
            // TD zone and the vertical profile share a distance axis. Allow
            // room past late contacts, or keep the whole pass on a go-around.
            // Full RWY expands only the plan, never the lower plot.
            const reach=last ? last.s+750 : extent(track,p=>p.s,0);
            const zoneEnd=Math.min(record.length,Math.max(3000,Math.ceil(reach/500)*500));
            this.airMax=approach ? 0 : zoneEnd;
            this.max=approach || zoom ? this.airMax : record.length;
            this.lower=approach ? this.final : this.zone;
            this.upper=this.airMax===this.max ? this.lower : this.full;
            this.upper.bounds(this.min,this.max);
            this.lower.bounds(this.min,this.airMax);

            // Path time is rounded to centiseconds; contact time to milliseconds.
            // Stop the signed V/S trace at contact, before the ground samples.
            const rollout=!approach && last ? track.findIndex(p=>p.t>last.t+.006) : -1;
            this.airPoints=rollout<0?track:track.slice(0,rollout);
            const edge=this.airPoints[this.airPoints.length-1];
            this.focusTD=!!(!approach && last && edge && Math.abs(edge.t-last.t)<.006);
            this.heightPoints=this.airPoints;
            if (this.focusTD) {
                // Only measured AGL continues; never extrapolate a short rollout.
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
            const p=this.paint(a?(this.zoom?'approach-2':'approach-8'):
                (this.zoom?'runway-zone':'runway-full'));
            const left=p.small?51:61, right=p.w-(p.small?42:50);
            const top=34, bottom=p.h-30;
            const gap=a?54:72;
            const split=top+(bottom-top-gap)*(a ? .56 : .42);
            const lower=split+gap;
            this.lowerStart=lower-28;
            this.nav.bind(this.upper,this.lower,this.u(current),left,right,this.lowerStart,this.scale);
            const x=this.axis=scale(this.upper.start,this.upper.end,left,right);
            this.x=point=>x(this.u(point));
            const {unit,factor}=this.distance;
            const ticks=a ? (this.upper.factor>1 ? detailTicks(this.upper,right-left) :
                range(this.min,0,this.zoom ? .5 : p.w<470 ? 2 : 1)) :
                distanceTicks(this.upper,right-left,factor);
            const shared=this.upper===this.lower;
            const airTicks=shared?ticks:distanceTicks(this.lower,right-left,factor);
            const airAxis=shared?x:scale(this.lower.start,this.lower.end,left,right);
            this.airX=point=>airAxis(point.s);
            const yLabel=(y,v,color=muted)=>p.text(v,left-7,y,color,'right');
            const yRight=(y,v,color=amber)=>p.text(v,right+7,y,color);
            const verticals = (y1,y2,vertical=false) => {
                const axis=vertical?airAxis:x;
                (vertical?airTicks:ticks).forEach(t=>p.line(axis(t),y1,axis(t),y2,grid));
            };
            const mark=(row,at,ys,contact=false) => {
                const line=this.guides[row];
                line.hidden=!ys.length || at<left-.01 || at>right+.01;
                if (line.hidden) return;
                const y1=row?lower:top, y2=row?bottom:split;
                line.style.left=at*this.scale+'px';
                line.style.top=y1*this.scale+'px';
                line.style.height=(y2-y1)*this.scale+'px';
                line.classList.toggle('thr-at-td',contact);
                for (let i=0;i<line.children.length;++i) {
                    const dot=line.children[i];
                    dot.hidden=i>=ys.length;
                    if (!dot.hidden) dot.style.top=(clamp(ys[i],y1,y2)-y1)*this.scale+'px';
                }
            };
            const layout={p,left,right,top,bottom,split,lower,x,airAxis,yLabel,yRight,verticals,mark};
            this.place=a?this.approach(layout):this.runway(layout);
            const axisLabels=(levels,map,y)=>{
                levels.forEach(t=>{
                    const value=a?String(Math.abs(t)):number(t*factor);
                    p.line(map(t),y,map(t),y+4,grid);
                    p.text(value,map(t),y+17,muted,'center');
                });
                p.text(a?'NM':unit,p.w-5,y+17,muted,'right');
            };
            if (!a) axisLabels(ticks,x,split);
            axisLabels(airTicks,airAxis,bottom);
            const node=this.plot;
            node.setAttribute('aria-valuemin','0');
            node.setAttribute('aria-valuemax',String(points.length-1));
            this.moveCursor();
        }
        runway(layout) {
            const {p,left,right,top,bottom,split,lower,x,airAxis,yLabel,yRight,verticals,mark}=layout;
            const {width,length,touches}=this.record;
            const points=this.points;
            const half=width/2;
            const limit=extent(visible(points,this.upper,this.u),v=>Math.abs(v.d),half)*1.17;
            const y=scale(-limit,limit,top,split);
            const tdEnd=Math.min(3000,length/3);
            const from=x(0), end=x(length), roadWidth=end-from;
            const runwayTop=y(-half), runwayBottom=y(half), centre=y(0);
            const strip=runwayBottom-runwayTop;
            const legends=[['Track',cyan]];
            if (!this.zoom && p.w>420) legends.push(['TDZ','#8cc6b7']);
            if (touches.length) legends.push(['TD',green,'dot']);
            const {unit,factor}=this.distance;
            p.title(13,'Plan · '+unit,legends,this.upper);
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
            const edge=unit==='m'?Math.round(width*factor)/2:Math.round(half);
            yLabel(runwayTop,'L '+edge);
            yLabel(centre,'CL');
            yLabel(runwayBottom,'R '+edge);
            touches.forEach(t=>{
                if (!this.upper.contains(t.s)) return;
                p.dot(x(t.s),y(t.d),7,bg);
                p.dot(x(t.s),y(t.d),5.3,green,'#defff4');
            });

            const air=this.airPoints;
            const heading=this.focusTD?'THR → TD'+(touches.length>1?' #'+touches.length:''):'Vertical';
            p.title(lower-25,heading,[[p.small?'V/S · fpm':'ABS V/S · fpm',amber,[4,3]],['AGL · ft',cyan]],this.lower);
            const shown=visible(air,this.lower,this.u);
            const heightTop=roundUp(extent(shown,v=>v.h,5)/3)*3;
            const speed=v=>{
                const contact=touches.find(c=>Math.abs(v.t-c.t)<.006);
                return contact ? contact.vs : v.vs;
            };
            const pos=extent(shown,speed,0), neg=extent(shown,v=>-speed(v),0);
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
            touches.forEach(t=>{
                if (this.lower.contains(t.s)) p.dot(airAxis(t.s),bottom,4.5,green,bg);
            });
            return current=>{
                const td=touches.some(t=>Math.abs(current.t-t.t)<.006);
                mark(0,this.x(current),[y(current.d)],td);
                const values=this.selected<this.heightPoints.length?[height(current.h)]:[];
                if (this.selected<air.length) values.push(vertical(speed(current)));
                mark(1,this.airX(current),values,td);
            };
        }
        approach(layout) {
            const {p,left,right,top,bottom,split,lower,yLabel,yRight,verticals,mark}=layout;
            const pts=this.points, altitude=v=>v.msl-this.record.elevation;
            const glide=u=>50-u*NM*Math.tan(3*Math.PI/180);
            const axis=this.upper, shown=visible(pts,axis,this.u);
            const low=axis.factor===1 ? 0 :
                Math.floor(shown.reduce((v,t)=>Math.min(v,altitude(t)),glide(axis.end))/50)*50;
            const step=roundUp((extent(shown,altitude,glide(axis.start))-low)/3);
            const gsMin=Math.max(0,Math.floor((Math.min.apply(null,shown.map(v=>v.gs))-5)/10)*10);
            const gsStep=roundUp((extent(shown,v=>v.gs,gsMin)+5-gsMin)/3);
            const alt=scale(low,low+3*step,split,top), gs=scale(gsMin,gsMin+3*gsStep,split,top);
            p.title(13,p.small?'Ht · ft':'Ht above THR · ft',
                [[p.small?'3°':'3° ref','#e1e9f0',[4,3]],['Ht',cyan],['GS · kt',amber]],axis);
            verticals(top,split);
            for(let i=0;i<=3;i++) {
                const value=low+i*step;
                p.line(left,alt(value),right,alt(value),grid);
                yLabel(alt(value),number(value));
                yRight(alt(value),number(gsMin+i*gsStep));
            }
            p.clip(left,top-2,right,split+2,()=>{
                p.line(left,alt(glide(axis.start)),right,alt(glide(axis.end)),'#e1e9f0',1.6,[5,5]);
                p.trace(pts,this.x,v=>alt(altitude(v)),cyan,2.6,split);
                p.trace(pts,this.x,v=>gs(v.gs),amber,2);
            });
            // At 1× include both sides of the full reference sector even
            // for a perfectly centred flight. Narrow the vertical window
            // faster than the distance axis when inspecting local deviations.
            // The X axis uses radial distance to THR, not along-track distance.
            const bound=NM*Math.sin(2.5*Math.PI/180);
            const sector=-axis.min*bound/(axis.factor*axis.factor);
            const {unit,factor}=this.distance;
            const limit=roundUp(extent(shown,v=>Math.abs(v.d)*1.15,Math.max(40,sector))*factor)/factor;
            const legends=[['Track',cyan]];
            if (-axis.end*bound<=limit) legends.unshift(['±2.5°','#c8d6e4',[4,4]]);
            p.title(split+29,'CL offset · '+unit,legends,axis);
            const y=scale(-limit,limit,lower,bottom);
            verticals(lower,bottom);
            [-limit,0,limit].forEach(v=>{
                yLabel(y(v),v===0?'CL':(v<0?'L ':'R ')+number(Math.abs(v)*factor));
                p.line(left,y(v),right,y(v),v?grid:'#8ea5bc',1,v?null:[7,5]);
            });
            p.clip(left,lower,right,bottom,()=>{
                [1,-1].forEach(k=>p.line(left,y(k*axis.start*bound),right,y(k*axis.end*bound),'#c8d6e4',1.25,[4,4]));
                p.trace(pts,this.x,v=>y(v.d),cyan,2.6);
            });
            return current=>{
                const at=this.x(current);
                mark(0,at,[alt(altitude(current)),gs(current.gs)]);
                mark(1,at,[y(current.d)]);
            };
        }

    }

    class Loads extends Surface {
        constructor(plot,tools) {
            super(plot,tools);
            this.time=new WindowX();
        }
        set(record) {
            if (!this.record || this.record.id!==record.id) {
                this.nav.stop();
                this.time.fit();
            }
            this.record=record;
            this.newSurface=true;
            const end = record.touches.length>1 ? 3.5 : 1.5;
            this.time.bounds(-1,end);
            const series=record.path.filter(v=>v.t>=-1 && v.t<=end);
            // A peak is a per-frame event, including at low logging rates.
            this.peaks=record.touches.map(t=>({t:t.t+t.peakDelay,g:t.g})).filter(v=>v.t<=end);
            this.series=series.concat(this.peaks).sort((a,b)=>a.t-b.t);
        }
        draw(scaleFactor=this.scale) {
            if (!this.record || !this.plot.clientWidth || !this.series.length) return;
            this.scale=scaleFactor;
            const p=this.paint('loads'), c=this.record.touches[0], axis=this.time;
            const series=visible(this.series,axis,v=>v.t);
            const min=Math.min(.9,Math.floor(Math.min.apply(null,series.map(v=>v.g))*10)/10);
            const max=Math.max(1.2,Math.ceil(extent(series,v=>v.g,1)*10)/10);
            const left=38,right=p.w-21, top=37,bottom=p.h-26;
            this.nav.bind(axis,axis,c.peakDelay,left,right,0,this.scale);
            const x=scale(axis.start,axis.end,left,right),y=scale(min,max,bottom,top);
            const label=c.g.toFixed(2)+(p.small?' G':' G  1st peak');
            p.title(16,'Load · G',[[label,green,'dot']],axis,this.nav.tools.offsetWidth/this.scale);
            [min,1,max].forEach(level=>{
                p.line(left,y(level),right,y(level),level===1?'#7993aa':grid,1,level===1?[4,4]:null);
                p.text(level.toFixed(1),left-7,y(level),muted,'right');
            });
            const ticks=axis.factor>1?detailTicks(axis,right-left):range(-1,axis.max,p.w<420&&axis.max>2?1:.5);
            ticks.forEach(t=>{
                p.line(x(t),top,x(t),bottom,t===0?'#a4bece':grid);
                const value=axis.factor>1?String(t):t.toFixed(1);
                p.text(t===0?'TD':value+'s',x(t),bottom+15,muted,'center',12);
            });
            p.clip(left,top-2,right,bottom+2,()=>{
                p.trace(this.series,v=>x(v.t),v=>y(v.g),cyan,2.2,bottom);
            });
            this.peaks.forEach(v=>{ if (axis.contains(v.t)) p.dot(x(v.t),y(v.g),4.6,green,bg); });
        }
    }
    Graph.Loads=Loads;
    window.ThresholdLRGraph=Graph;
})();
