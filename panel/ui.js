(function () {
    'use strict';
    const NM=1852/.3048;
    // Only horizontal runway distances and centerline offsets change units.
    const distances={ft:{unit:'ft',factor:1},m:{unit:'m',factor:.3048}};
    const kinds={ landing:'Landing', missed:'Go-around', touchgo:'Touch & Go', approach:'Approach', rollout:'Rollout' };
    const phases={
        ready:'Ready', airborne:'Ready', approach:'REC · APP', rollout:'REC · Rollout',
        waiting:'Waiting for data', menu:'Main menu', paused:'Paused', disconnected:'SimConnect offline',
        replay:'Replay · REC off'
    };
    const show=(node,visible)=>{ node.hidden=!visible; };
    const text=(node,value)=>{ if (node.textContent!==value) node.textContent=value; };
    const pressed=(node,on)=>node.setAttribute('aria-pressed',String(on));
    // Native panel gestures can consume the click after a mouse press.
    // Select on primary down. The click path also covers keyboard and pad;
    // selecting an already-active tab or range is a no-op.
    function bindChoice(button,select) {
        const choose=e=>{
            if (button.disabled || (e.type==='mousedown' && e.button!==0 && e.which!==1)) return;
            e.stopPropagation();
            select();
        };
        button.addEventListener('mousedown',choose,true);
        button.addEventListener('click',choose,true);
    }
    const str=(n,places)=>n==null || !isFinite(n)?'—':Number(n).toFixed(places||0)
        .replace('-','−').replace(/\B(?=(\d{3})+(?!\d))/g,',');
    const sign=(n,places)=>(n>0?'+':'')+str(n,places);
    const side=n=>Math.abs(n)<.05?'':n<0?'L':'R';
    const deviation=n=>side(n)+' '+str(Math.abs(n),1);
    const time=seconds=>[Math.floor(seconds/3600)%24,Math.floor(seconds/60)%60,Math.floor(seconds)%60]
        .map(n=>('0'+n).slice(-2)).join(':')+' Z';
    const safeCode=s=>/^[A-Z0-9-]{1,8}$/.test(s)?s:'';
    const place=r=>r.length===0 || !r.airport?'RWY unknown':safeCode(r.airport);
    const field=(label,value,unit,extra,alt)=>'<div class="thr-field"><div class="thr-label">'+label+
        '</div><div class="thr-value'+(alt?' thr-alt':'')+'">'+value+
        (unit?'<small>'+unit+'</small>':'')+'</div>'+
        (extra?'<div class="thr-extra">'+extra+'</div>':'')+'</div>';
    const note=(name,value)=>'<div class="thr-note">'+name+'<b>'+value+'</b></div>';
    const cell=(name,value,unit)=>'<div><span>'+name+'</span><b>'+value+
        (unit?' <small>'+unit+'</small>':'')+'</b></div>';
    const metric=(label,value)=>'<div>'+label+'<b>'+value+'</b></div>';

    function summary(r,distance) {
        const td=r.touches[0], path=r.path;
        if (!td) {
            const p=path[path.length-1];
            if (!p) return '';
            const past=p.s>=0;
            const low=path.reduce((n,v)=>Math.min(n,v.h),Infinity);
            return field(past?'Past THR':'To THR',past?str(p.s*distance.factor):str(Math.hypot(p.s,p.d)/NM,2),past?distance.unit:'NM',
                         r.kind==='missed'?'No TD':'Recording',true)+
                field('AGL',str(p.h),'ft','Min '+str(low)+' ft')+
                field('V/S',sign(p.vs),'fpm','Pitch '+sign(p.pitch,1)+'°')+
                field('GS',str(p.gs),'kt','IAS '+str(p.ias)+' kt');
        }
        const slope=Number.isFinite(r.slopePct)?'Slope '+sign(r.slopePct,2)+'%':'';
        const count=r.contacts-1;
        return field(td.source==='fit'?'REL V/S (est.)':'REL V/S',str(td.rate),'fpm',slope)+
            field('ABS V/S',str(td.vs),'fpm')+
            field('G FORCE',str(td.g,2),'G',count+(count===1?' bounce':' bounces'));
    }

    function tdData(r) {
        const td=r.touches[0];
        if (!td) return '';
        const deg=v=>v==null?'—':sign(v,1)+'°';
        const wind=r.wind>0?'<svg viewBox="0 0 20 20" aria-hidden="true" style="transform:rotate('+
            Math.round(r.windFrom)+'deg)"><path d="M10 1v17m-6-6 6 6 6-6"/></svg>':'';
        return note('IAS',str(td.ias)+' kt')+note('GS',str(td.gs)+' kt')+
            note('WIND',r.wind==null?'—':wind+str(r.wind)+' kt')+
            note('PITCH',deg(td.pitch))+note('BANK',deg(td.bank))+note('SLIP',deg(r.beta));
    }

    function crossing(r, h) {
        const td=r.touches[0];
        if (!h) return {h:0,t:0,vs:td.vs,pitch:td.pitch,ias:td.ias};
        for(let i=r.path.length-1;i>0;i--) {
            const a=r.path[i-1], b=r.path[i];
            if (b.t>0 || a.h<h || b.h>h || a.h===b.h) continue;
            const f=(a.h-h)/(a.h-b.h);
            const mix=(v,w)=>v+f*(w-v);
            return {h,t:mix(a.t,b.t),vs:mix(a.vs,b.t===0?td.vs:b.vs),
                pitch:mix(a.pitch,b.pitch),ias:mix(a.ias,b.ias)};
        }
        return null;
    }

    function flare(r,get) {
        const td=r.touches[0], start=crossing(r,50);
        const reduction=start && start.vs<-10 ? 100*(1-Math.abs(td.vs/start.vs)) : null;
        get('flare-stats').innerHTML=metric('Flare',start?str(-start.t,1)+' s':'—')+
            metric('Δ Pitch',start?sign(td.pitch-start.pitch,1)+'°':'—')+
            metric('Sink arrest',reduction==null?'—':str(reduction)+'%');
        get('loads').setAttribute('aria-label','Load trace, first peak '+str(td.g,2)+' G. Plus and minus zoom. Zero resets zoom.');
        let html='<div class="thr-explain">Peak at TD + '+str(td.peakDelay,2)+' s · 1.5 s max per contact.</div>';
        const row=(values,tag)=>'<div class="thr-tr" role="row">'+values.map(v=>'<span role="'+tag+'">'+v+'</span>').join('')+'</div>';
        html+='<div class="thr-table" role="table" aria-label="Last 50 ft">'+
            row(['AGL ft','V/S fpm','Pitch °','IAS kt','To TD s'],'columnheader');
        for (let height=50;height>=0;height-=10) {
            const p=crossing(r,height);
            html+=row(p?[height||'TD',sign(p.vs),sign(p.pitch,1),str(p.ias),str(-p.t,1)]:
                          [height,'—','—','—','—'],'cell');
        }
        get('flare-data').innerHTML=html+'</div>';
    }

    class Panel {
        constructor(root, choose, configure, fetchHistory) {
            this.root=root;
            const get=id=>root.querySelector('#thr-'+id);
            this.get=get;
            this.select=choose;
            this.distance=distances.ft;
            this.zoom={runway:true,approach:false};
            this.view='runway';
            this.dialog='';
            this.record=null;
            this.state=null;
            this.follow=true;
            this.selection=0;
            this.pinned=null;
            this.page=null;
            this.connected=false;
            this.folded=true;
            this.scale=1;
            this.graph=new window.ThresholdLRGraph(get('plot'),get('zoom'),(pt,a,r)=>this.readout(pt,a,r));
            this.loads=new window.ThresholdLRGraph.Loads(get('loads'),get('load-zoom'));
            this.tabs=Array.from(root.querySelectorAll('[data-view]'));
            this.tabs.forEach(button=>bindChoice(button,()=>{
                const view=button.getAttribute('data-view');
                if (view===this.view) return;
                this.view=view;
                this.showView();
            }));
            ['close','full'].forEach(id=>bindChoice(get(id),()=>{
                const zoom=id==='close';
                if (this.view==='flare' || this.zoom[this.view]===zoom) return;
                this.zoom[this.view]=zoom;
                this.showView();
            }));
            get('reset').addEventListener('click',()=>this.graph.reset());
            get('settings').addEventListener('click',()=>this.open('config'));
            get('history').addEventListener('click',()=>this.open('book'));
            get('newer').addEventListener('click',()=>{
                const start=this.page.offset-this.state.list.length;
                if (start>0) fetchHistory(start);
                else this.showPage(this.state);
            });
            get('older').addEventListener('click',()=>fetchHistory(this.page.offset+this.page.list.length));
            root.querySelectorAll('[data-dismiss]').forEach(b=>b.addEventListener('click',()=>this.close()));
            get('shade').addEventListener('click',e=>{if(e.target===get('shade')) this.close();});
            root.addEventListener('keydown',ev=>{
                if (this.dialog && ev.key==='Escape') {ev.stopPropagation(); this.close();}
            });
            get('plus').addEventListener('click',()=>this.adjust(this.draft+1));
            get('minus').addEventListener('click',()=>this.adjust(this.draft-1));
            root.querySelectorAll('[data-hz]').forEach(b=>b.addEventListener('click',()=>this.adjust(+b.getAttribute('data-hz'))));
            this.unitButtons=Array.from(root.querySelectorAll('[data-distance]'));
            this.unitButtons.forEach(b=>bindChoice(b,()=>this.setDistance(b.getAttribute('data-distance'))));
            get('apply').addEventListener('click',()=>{
                configure(this.draft,this.showPopup,this.draftUnit==='m',this.replay);
                this.close();
            });
            get('popup').addEventListener('click',()=>this.setPopup(!this.showPopup));
            get('replay').addEventListener('click',()=>this.setReplay(!this.replay));
            get('settings').disabled=true;
            get('history').disabled=true;
            this.resize();
        }
        setPopup(value) {
            this.showPopup=value;
            this.get('popup').setAttribute('aria-checked',String(value));
        }
        setReplay(value) {
            this.replay=value;
            this.get('replay').setAttribute('aria-checked',String(value));
        }
        setDistance(unit) {
            this.draftUnit=unit;
            this.unitButtons.forEach(b=>pressed(b,b.getAttribute('data-distance')===unit));
        }
        fold(value) {
            this.close();
            if (value) this.stopPan();
            this.folded=value;
            this.root.classList.toggle('thr-folded',value);
            const b=this.get('toggle');
            b.setAttribute('aria-expanded',String(!value));
            b.setAttribute('aria-label',value?'Expand report':'Back to summary');
            b.title=b.getAttribute('aria-label');
            text(b.querySelector('span'),value?'Expand':'Summary');
            this.refreshHeading();
        }
        stopPan() {
            this.graph.nav.stop();
            this.loads.nav.stop();
        }
        updateCard(record,first) {
            if (!this.follow || !this.state) return;
            const list=this.state.list, current=list[0];
            if (current && current.id===record.id) {
                if (current.rev>=record.rev) return;
                list[0]=record;
            } else {
                // The manual card may still show standby when no runway was
                // available until touchdown. Only the first event can open it.
                if (!first) return;
                list.unshift(record);
                this.selection=record.id;
            }
            this.refreshHeading();
        }
        selectedItem() {
            if (!this.state) return null;
            return this.state.list.find(r=>r.id===this.selection) ||
                (this.pinned && this.pinned.id===this.selection ? this.pinned : null);
        }
        refreshHeading() {
            const s=this.state;
            const item=this.selectedItem();
            const g=this.get;
            text(g('airport'),item && item.airport ? place(item) : 'Landing Rate');
            show(g('runway'),!!(item && item.rwy));
            text(g('runway'),item?safeCode(item.rwy):'');
            const label=item?kinds[item.kind]:'Ready';
            const replay=s && s.phase==='replay';
            text(g('kind'),replay?'Replay':this.folded?window.ThresholdLRCard.label(item,label):label);
            text(g('time'),item?time(item.zulu):'');
            if (!this.folded) return;
            const phase=this.connected && s ? phases[s.phase] : g('phase').textContent;
            const html=window.ThresholdLRCard.content(item,phase || 'Waiting for approach');
            if (html!==this.lastCard) { g('summary').innerHTML=html; this.lastCard=html; }
            this.root.classList.toggle('thr-idle',!item || !item.contacts);
        }
        resize() {
            const w=this.root.clientWidth,h=this.root.clientHeight;
            if (!w || !h) return;
            const width=w/this.scale;
            this.root.classList.toggle('thr-small',width<665);
            this.root.classList.toggle('thr-narrow',width<475);
            this.root.classList.toggle('thr-mini',width<348);
            this.root.classList.toggle('thr-compact',h/this.scale<740);
            this.graph.scale=this.scale;
            if (this.folded) return;
            if (!this.get('chart').hidden && !this.get('detail').hidden) {
                const panel=this.get('detail'), plot=this.get('plot');
                const available=panel.parentElement.clientHeight-panel.offsetHeight+plot.offsetHeight-2;
                this.root.style.setProperty('--plot',Math.max(Math.round(242*this.scale),available)+'px');
                this.graph.draw();
            } else if (this.view==='flare' && this.record && !this.get('flare').hidden) {
                const panel=this.get('detail'), plot=this.get('loads');
                const available=panel.parentElement.clientHeight-panel.offsetHeight+plot.offsetHeight-2;
                plot.style.height=Math.max(Math.round(106*this.scale),available)+'px';
                this.loads.draw(this.scale);
            }
        }
        open(name) {
            const g=this.get;
            this.dialog=name;
            show(g('shade'),true);
            show(g('book'),name==='book');
            show(g('config'),name==='config');
            g(name==='book'?'history':'settings').setAttribute('aria-expanded','true');
            if (name==='book') this.showPage(!this.follow && this.page && this.page.offset?this.page:this.state);
            else {
                this.adjust(this.state.hz);
                this.setDistance(this.distance.unit);
                this.setReplay(this.state.phase==='replay');
                this.setPopup(this.state.popup!==false);
            }
            g(name).querySelector('[data-dismiss]').focus();
        }
        close() {
            if (!this.dialog) return;
            const source = this.get(this.dialog==='book'?'history':'settings');
            show(this.get('shade'),false);
            this.dialog='';
            source.setAttribute('aria-expanded','false');
            source.focus();
        }
        adjust(hz) {
            const g=this.get;
            this.draft=Math.max(1,Math.min(30,hz));
            text(g('frequency'),this.draft+' Hz');
            g('minus').disabled=this.draft===1;
            g('plus').disabled=this.draft===30;
            this.root.querySelectorAll('[data-hz]').forEach(b=>pressed(b,+b.getAttribute('data-hz')===this.draft));
        }
        showPage(page) {
            if (this.dialog!=='book') return;
            if (page.offset && (page.total!==this.state.total || page.oldest!==this.state.oldest || !page.list.length))
                page=this.state;
            if (!this.page || this.page.offset!==page.offset) this.get('book').scrollTop=0;
            this.page=page;
            const rows=this.get('rows');
            const data=page.list, start=page.offset||0, end=start+data.length;
            show(this.get('pages'),page.total>this.state.list.length);
            text(this.get('page'),(start+1)+'–'+end+' / '+page.total);
            this.get('newer').disabled=!start;
            this.get('older').disabled=end>=page.total;
            let html=this.follow?'':'<button class="thr-follow" data-id="0">Follow latest</button>';
            data.forEach(r=>{
                const active=r.id===this.selection;
                const result=r.rate==null?kinds[r.kind]:str(r.rate)+' fpm';
                html+='<button data-id="'+Number(r.id)+'" aria-pressed="'+active+'"><span><b>'+place(r)+' '+
                    safeCode(r.rwy)+'</b><small>'+time(r.zulu)+' · '+kinds[r.kind]+'</small></span><strong '+
                    (r.kind==='missed'?'class="thr-ga"':'')+'>'+result+'</strong></button>';
            });
            if (this.lastHistory===html) return;
            this.lastHistory=html;
            rows.innerHTML=html;
            rows.querySelectorAll('button').forEach(button=>button.addEventListener('click',()=>{
                const id=+button.getAttribute('data-id');
                this.follow=!id || id===this.state.list[0].id;
                this.selection=id||this.state.list[0].id;
                this.pinned=this.follow?null:this.page.list.find(r=>r.id===id);
                this.close();
                this.select(this.selection);
            }));
        }
        problem(message) {
            const g=this.get;
            this.connected=false;
            g('settings').disabled=true;
            g('apply').disabled=true;
            text(g('phase'),message);
            if (this.folded) this.refreshHeading();
            g('phase').classList.add('thr-warning');
            if (!this.record) {
                text(g('empty-title'),'Recorder offline');
                text(g('empty-caption'),'The WASM module may still be loading. If this persists, check the package and reload the flight.');
            }
        }
        status(s) {
            const g=this.get;
            this.connected=true;
            // An in-flight state reply can predate a pushed touchdown update.
            const current=this.state && this.state.list[0], next=s.list[0];
            if (this.folded && current && current.kind==='rollout' && next &&
                current.id===next.id && current.rev>next.rev) s.list[0]=current;
            this.state=s;
            const previous=this.distance;
            if (typeof s.runwayMeters==='boolean') this.distance=s.runwayMeters?distances.m:distances.ft;
            this.root.classList.toggle('thr-replaying',s.phase==='replay');
            g('settings').disabled=false;
            g('apply').disabled=false;
            g('history').disabled=!s.list.length;
            text(g('hz'),s.hz+' Hz');
            text(g('effective'),s.actual>0 && s.phase!=='paused'?'Effective rate: '+str(s.actual,1)+' Hz':'Range: 1–30 Hz');
            let label=phases[s.phase] || 'Waiting for data';
            if (!s.storage) label+=' · Save failed';
            if (s.phase==='waiting' && s.error) label+=' · Error '+s.error;
            g('phase').classList.toggle('thr-warning',!s.storage || ['disconnected','paused','waiting'].indexOf(s.phase)>=0);
            text(g('phase'),label);
            // The regular state poll carries only the first page. Keep the
            // selected older report until its slot actually rolls out.
            if (this.pinned && (!s.oldest || this.pinned.id<s.oldest)) this.pinned=null;
            if (!this.selectedItem()) this.follow=true;
            if (this.follow) this.selection=s.list.length?s.list[0].id:0;
            if (this.dialog==='book') {
                if (!s.list.length) this.close();
                else this.showPage(this.page && this.page.offset?this.page:s);
            }
            this.refreshHeading();
            // Settings do not change a saved flight's revision. Repaint the
            // cached report without downloading the track or changing history.
            if (previous!==this.distance && this.record && this.record.id===this.selection)
                this.display(this.record);
            if (!this.selection) {
                this.record=null;
                show(g('wait'),true); show(g('detail'),false);
                text(g('airport'),'Landing Rate'); show(g('runway'),false);
                text(g('kind'),s.phase==='replay'?'Replay':'Ready'); text(g('time'),'');
                text(g('count'),s.runways?'Nearby: '+s.runways+' runways':'');
                if (s.phase==='replay') {
                    text(g('empty-title'),'Replay mode');
                    text(g('empty-caption'),'Turn off Replay mode in Settings to resume recording.');
                } else if (s.phase==='disconnected') {
                    text(g('empty-title'),'Waiting for SimConnect');
                    text(g('empty-caption'),'Reconnecting…');
                } else if (s.phase==='waiting' || s.phase==='menu') {
                    text(g('empty-title'),'Waiting for data');
                    text(g('empty-caption'),'Recording starts automatically in flight.');
                } else {
                    text(g('empty-title'),s.phase==='paused'?'Paused':'Waiting for approach');
                    text(g('empty-caption'),'Recording starts 8 NM from the threshold, even with this panel closed.');
                }
            }
            return this.selection;
        }
        loading() {
            const g=this.get;
            show(g('detail'),false); show(g('wait'),true);
            text(g('empty-title'),'Loading track…');
            text(g('empty-caption'),'');
            text(g('count'),'');
        }
        missingReport() {
            this.record=null;
            this.loading();
            text(this.get('empty-title'),'Track unavailable');
            text(this.get('empty-caption'),'Open History to select another approach.');
        }
        display(r) {
            const g=this.get;
            const change=!this.record || this.record.id!==r.id;
            const touchdown=!change && !this.record.touches.length && r.touches.length;
            if (change || touchdown) {
                this.view=r.touches.length?(r.length?'runway':'flare'):'approach';
                this.root.querySelector('.thr-main').scrollTop=0;
            }
            this.record=r;
            show(g('wait'),false); show(g('detail'),true);
            this.refreshHeading();
            text(g('count'),str(r.samples)+' pts · '+r.hz+' Hz');
            g('metrics').classList.toggle('thr-inbound',!r.touches.length);
            const html=summary(r,this.distance);
            if (this.metrics!==html) {g('metrics').innerHTML=html; this.metrics=html;}
            const data=tdData(r);
            show(g('td'),!!data);
            if (this.tdInfo!==data) {g('td').innerHTML=data; this.tdInfo=data;}
            this.showView();
        }
        unavailable(title,subtitle) {
            const g=this.get;
            show(g('unavailable'),true);
            show(g('chart'),false); show(g('flare'),false);
            g('unavailable').innerHTML='<b>'+title+'</b><span>'+subtitle+'</span>';
        }
        showView() {
            if (!this.record) return;
            const g=this.get, r=this.record, td=r.touches[0], app=this.view==='approach';
            if (this.view!==this.previousView) this.stopPan();
            this.previousView=this.view;
            this.tabs.forEach(b=>b.setAttribute('aria-selected',String(this.view===b.getAttribute('data-view'))));
            show(g('unavailable'),false);
            if (this.view==='flare') {
                if (!td) return this.unavailable('No touchdown',r.kind==='missed'?'Go-around recorded.':'The last 50 ft will appear after touchdown.');
                show(g('flare'),true); show(g('chart'),false);
                flare(r,g);
                this.loads.set(r);
                this.resize();
                return;
            }
            if (!r.length) return this.unavailable('RWY unknown','Runway threshold not found. TD rates and flare data are still available.');
            const hasData=r.path.some(p=>app?p.s<0:p.s>=0);
            if (!hasData) {
                if (app) return this.unavailable('No final approach data','This track starts past the threshold.');
                return this.unavailable(r.kind==='missed'?'Go-around before THR':'Before THR','Runway profiles start at the threshold.');
            }
            show(g('chart'),true); show(g('flare'),false);
            text(g('full'),app?'8 NM':'Full RWY'); text(g('close'),app?'2 NM':'TD zone');
            g('close').disabled=app?!r.path.some(p=>p.s<=0&&Math.hypot(p.s,p.d)<2*NM):r.length<=3000;
            let zoom=this.zoom[this.view] && !g('close').disabled;
            if (!this.graph.set(r,this.view,zoom,this.distance)) {
                if (!zoom || !this.graph.set(r,this.view,false,this.distance))
                    return this.unavailable('No samples','No track in this range.');
                zoom=false;
            }
            this.zoom[this.view]=zoom;
            pressed(g('full'),!zoom); pressed(g('close'),zoom);
            const anchor=app?'End':td?'TD':'End';
            text(g('anchor'),anchor);
            g('reset').setAttribute('aria-label','Jump to '+anchor);
            const first=r.path[0], last=r.path[r.path.length-1];
            const {unit,factor}=this.distance;
            const distance=feet=>str(feet*factor)+' '+unit;
            const length=str(r.length*factor)+' × '+distance(r.width);
            const over=r.path.find(v=>v.s===0);
            g('chart-title').innerHTML=app?'<b>'+(over?'THR elev.':'RWY elev.')+'</b>'+str(r.elevation)+' ft':'<b>RWY</b>'+length;
            const entry=note('TCH',over?str(over.h,1)+' ft':'—');
            const notes=g('notes');
            if (app) {
                notes.innerHTML=note('Start',str(Math.hypot(first.s,first.d)/NM,2)+' NM')+entry+
                    note('THR GS',over?str(over.gs)+' kt':'—');
            } else {
                const pct=td?' · '+str(100*td.s/r.length,1)+'%':'';
                notes.innerHTML=entry+note('TD',td?distance(td.s)+pct:'—')+
                    note('RWY left',td?distance(r.length-td.s):'—')+
                    note('Rollout',td?distance(Math.max(0,last.s-td.s)):'—');
                if (r.touches.length>1) {
                    const links=document.createElement('div');
                    links.className='thr-contact';
                    r.touches.forEach((v,i)=>{
                        const button=document.createElement('button');
                        button.textContent='#'+(i+1)+' '+str(v.rate)+' / '+str(v.vs)+' fpm '+str(v.g,2)+' G';
                        button.title='TD '+(i+1)+': REL V/S, ABS V/S, peak G force';
                        button.addEventListener('click',()=>this.graph.jump(v.s));
                        links.appendChild(button);
                    });
                    notes.appendChild(links);
                }
            }
            this.resize();
        }
        readout(p,approach,r) {
            const atTD=!approach && r.touches.find(c=>Math.abs(p.t-c.t)<.006);
            const vs=atTD?atTD.vs:p.vs;
            const {unit,factor}=this.distance;
            const html=cell(approach?'To THR':'Pos.',approach?str(Math.abs(this.graph.u(p)),2):str((atTD?atTD.s:p.s)*factor),approach?'NM':unit)+
                cell(approach?'Ht':'AGL',approach?str(p.msl-r.elevation):str(p.h,1),'ft')+
                cell('ABS V/S',sign(vs),'fpm')+
                cell('CL dev.',deviation(p.d*factor),unit)+
                (approach?'':cell('Pitch',sign(p.pitch,1)+'°'))+
                cell(approach?'GS':'IAS',str(approach?p.gs:p.ias),'kt');
            if (this.lastReadout!==html) {this.get('readout').innerHTML=html;this.lastReadout=html;}
            return this.get('readout').textContent;
        }
    }
    window.ThresholdLRPanel=Panel;
})();
