(function () {
    'use strict';

    // Pull only when the toolbar window is visible. Never splice partial pages
    // from different approaches or from successive revisions of a live approach.
    class Link {
        constructor(root, transmit) {
            this.tx=transmit;
            this.active=false;
            this.pending=null;
            this.panel=new window.ThresholdLRPanel(root,id=>this.fetch(id),
                (hz,popup,meters,replay)=>this.send('config '+[hz,+popup,+meters,+replay].join(' ')),
                offset=>this.send('history '+offset));
        }
        send(payload) {
            if (!this.active) return;
            try {
                const call=this.tx('THRESHOLD_LR_REQUEST_V1',payload);
                if (call && call.catch) call.catch(()=>this.panel.problem('Recorder offline'));
            } catch (e) {
                this.panel.problem('Recorder offline');
            }
        }
        resume() {
            if (this.active) return;
            this.active=true;
            this.lastReply=Date.now();
            this.poll();
            this.timer=setInterval(()=>this.poll(),1000);
        }
        suspend() {
            this.active=false;
            clearInterval(this.timer);
            this.pending=null;
            this.panel.stopPan();
            this.panel.close();
        }
        fold(value) {
            this.panel.fold(value);
            this.pending=null;
            if (!value && this.active) {
                if (this.panel.record && this.panel.record.id===this.panel.selection)
                    this.panel.showView();
                this.send('state');
            }
        }
        poll() {
            if (Date.now()-this.lastReply>5500) this.panel.problem('No recorder response');
            this.send('state');
            const r=this.panel.root;
            const size=r.clientWidth+'x'+r.clientHeight;
            if (size!==this.size) {
                this.size=size;
                this.panel.resize();
            }
        }
        fetch(id) {
            if (!id) return;
            this.missing=0;
            if (!this.panel.record || this.panel.record.id!==id) this.panel.loading();
            this.pending={id,rev:-1,when:Date.now(),parts:[],count:0};
            this.send('get '+id);
        }
        receive(message) {
            if (!this.active) return;
            let data=message;
            if (typeof data==='string') {
                try { data=JSON.parse(data.replace(/\0+$/,'')); } catch (e) { return; }
            }
            if (!data) return;
            if (data.type==='history' && Array.isArray(data.list)) {
                this.panel.showPage(data);
                return;
            }
            if (data.type==='state' && Array.isArray(data.list)) {
                this.lastReply=Date.now();
                const id=this.panel.status(data);
                if (this.panel.folded) {
                    this.pending=null;
                    this.panel.resize();
                    if (this.layout) this.layout();
                    return;
                }
                const brief=this.panel.selectedItem();
                if (!brief || this.missing===id) { this.pending=null; return; }
                const got=this.panel.record;
                if (got && got.id===id && got.rev>=brief.rev && !this.pending) return;
                if (!this.pending || this.pending.id!==id || Date.now()-this.pending.when>2400)
                    this.fetch(id);
                return;
            }
            const assembling=this.pending;
            if (data.type==='unavailable' && assembling && data.id===assembling.id) {
                this.pending=null;
                this.missing=data.id;
                this.panel.missingReport();
                return;
            }
            if (data.type!=='page' || this.panel.folded || !assembling || data.id!==assembling.id ||
                data.id!==this.panel.selection || data.rev<assembling.rev ||
                data.i<0 || data.i>=data.pages || data.pages>1000 || !Array.isArray(data.points)) return;
            if (data.rev>assembling.rev) {
                assembling.rev=data.rev;
                assembling.parts=new Array(data.pages);
                assembling.count=0;
            }
            if (data.pages!==assembling.parts.length || assembling.parts[data.i]) return;
            assembling.parts[data.i]=data;
            if (++assembling.count!==data.pages) return;
            const first=assembling.parts[0];
            const report=first.info;
            if (!report || report.id!==data.id || report.rev!==data.rev) return;
            report.samples=first.samples;
            report.path=[];
            assembling.parts.forEach(page=>page.points.forEach(v=>{
                report.path.push({s:v[0]/10,d:v[1]/10,h:v[2]/10,msl:v[3]/10,vs:v[4],
                    gs:v[5]/10,ias:v[6]/10,pitch:v[7]/10,t:v[8]/100,g:v[9]/100});
            }));
            this.pending=null;
            this.panel.display(report);
        }
    }

    window.ThresholdLRLink=Link;
})();
