(function () {
    'use strict';
    const manualId='PANEL_THRESHOLD_LR_REPORT';
    const summaryId='PANEL_THRESHOLD_LR_SUMMARY';
    const request='THRESHOLD_LR_REQUEST_V1';
    const displayTime=10000;

    // Each native panel has its own viewport. Its virtualHeight can be the
    // 194 px card itself. Use MSFS's full screen reference, never that rect,
    // for the expanded limit, typography and the bottom resize handle.
    function screenSize() {
        const height=Number(window.viewportScreenHeight || window.unscaledScreenHeight || window.screenHeight);
        if (height>=540) return height;
        if (typeof Coherent!=='undefined') return Math.max(720,window.screen.height || 0,window.innerHeight);
        return window.innerHeight;
    }

    // Both SPBs use the same view. Only the report needs a toolbar button.
    class IngamePanelThresholdLR extends TemplateElement {
        connectedCallback() {
            super.connectedCallback();
            if (this.link) return;
            const frame=this.frame=this.querySelector('ingame-ui');
            const root=this.root=this.querySelector('#thr');
            this.auto=frame.getAttribute('panel-id')===summaryId;
            this.link=new window.ThresholdLRLink(root,(event,payload)=>this.bus.callWasm(event,payload));
            this.link.layout=()=>this.fit();
            // In MSFS a returned listener is not necessarily connected: native
            // registration may still be waiting for ON_VIEW_LOADED. In
            // particular, don't lose the automatic view's one-shot handshake.
            const bus=this.bus=RegisterCommBusListener(()=>{
                if (!this.link || this.bus!==bus) return;
                if (this.auto) this.notify('popup-ready');
                else this.visibility();
            });
            this.bus.on('THRESHOLD_LR_RESPONSE_V1',payload=>this.link && this.link.receive(payload));
            this.activate=()=>this.open();
            this.deactivate=()=>this.hide();
            this.resize=()=>{this.fit();this.link.panel.resize();};
            this.switchMode=()=>{
                this.keep();
                this.link.fold(!this.link.panel.folded);
                this.resize();
            };
            this.dismiss=()=>this.closeWindow();
            this.minimize=()=>{
                this.keep();
                this.setShortcut(true);
                this.link.suspend();
                this.fit();
            };
            this.restore=()=>{
                if (this.iconDragged) return;
                this.setShortcut(false);
                this.open();
            };
            this.visibility=()=>{
                if (this.auto) return;
                const hidden=['panelInvisible','panelInactive','minimized','hide'].some(n=>frame.classList.contains(n));
                if (hidden) this.hide();
                else this.open();
            };
            const g=this.link.panel.get;
            g('toggle').addEventListener('click',this.switchMode);
            g('exit').addEventListener('click',this.dismiss);
            g('minimize').addEventListener('click',this.minimize);
            g('shortcut').addEventListener('click',this.restore);
            this.bus.on('THRESHOLD_LR_LANDING_V1',message=>this.present(message));
            this.bus.on('THRESHOLD_LR_LANDING_UPDATE_V1',message=>this.present(message,true));
            if (this.auto) {
                // The 2024 toolbar can restore buttonVisible=true even for a
                // non-managed helper. Hide only its button, not the listener.
                const toolbar=this.toolbar=RegisterToolBarListener(()=>{
                    if (this.link && this.toolbar===toolbar) toolbar.setButtonEnabled(summaryId,false);
                });
                this.toolbar.onPanelActiveChange((id,active)=>{
                    if (id!==manualId) return;
                    this.manualOpen=active;
                    if (active) this.hide();
                });
                frame.addEventListener('panelInactive',this.deactivate);
                this.hide();
            } else {
                frame.addEventListener('panelActive',this.activate);
                frame.addEventListener('panelInactive',this.deactivate);
                if (window.MutationObserver) {
                    this.observer=new MutationObserver(this.visibility);
                    this.observer.observe(frame,{attributes:true,attributeFilter:['class']});
                }
            }
            this.initHandles();
            window.addEventListener('resize',this.resize);
            if (window.ResizeObserver) {
                this.resizeObserver=new ResizeObserver(this.resize);
                this.resizeObserver.observe(root);
            }
        }
        notify(payload) {
            const call=this.bus.callWasm(request,payload);
            if (call && call.catch) call.catch(()=>{});
        }
        setShortcut(value) {
            this.shortcut=value;
            this.frame.classList.toggle('thr-icon-frame',value);
            this.root.classList.toggle('thr-icon',value);
        }
        open() {
            if (this.link.active || this.shortcut) return;
            this.link.panel.follow=true;
            this.link.fold(true);
            this.link.resume();
            this.resize();
        }
        present(raw,update=false) {
            // A minimized manual panel owns its icon. Do not create an
            // automatic duplicate, or open a previously closed manual panel.
            if (!this.link || this.manualOpen) return;
            const refresh=update || (!this.auto && !this.shortcut);
            if (refresh && (!this.link.active || !this.link.panel.folded)) return;
            let record=raw;
            if (typeof record==='string') {
                try { record=JSON.parse(raw.replace(/\0+$/,'')); } catch (e) { return; }
            }
            if (!record || !record.id || !record.contacts) return;
            if (refresh) {
                // A later normal-speed latch, peak or bounce must not steal
                // focus, restart the countdown or reopen a dismissed card.
                this.link.panel.updateCard(record,!update);
                if (!update) this.fit();
                return;
            }
            // A user reading an older approach keeps control of that view.
            if (this.link.active && !this.link.panel.folded) return;
            this.keep();
            this.setShortcut(false);
            this.classList.remove('thr-silent');
            this.frame.classList.remove('panelInactive','panelInvisible','hide');
            this.link.panel.status({list:[record],phase:'rollout',hz:record.hz,active:record.id,
                storage:true,popup:true});
            this.open();
            this.root.classList.add('thr-countdown');
            this.timer=setTimeout(this.minimize,displayTime);
            this.notify('popup-shown');
        }
        keep() {
            clearTimeout(this.timer);
            this.root.classList.remove('thr-countdown');
        }
        hide() {
            this.keep();
            if (this.motion) this.end();
            this.setShortcut(false);
            this.link.suspend();
            if (this.auto) {
                this.classList.add('thr-silent');
                if (typeof Coherent!=='undefined')
                    Coherent.trigger('UPDATE_PANEL_RECT',this.frame.getAttribute('panel-id'),0,0,0,0);
            }
            this.lastSize='';
        }
        closeWindow() {
            this.hide();
            if (!this.auto) {
                const frame=this.frame;
                frame.classList.add('panelInvisible');
                if (frame.sendRect) frame.sendRect();
                if (frame.closePanel) frame.closePanel();
                else if (typeof Coherent!=='undefined')
                    Coherent.call('TOOLBAR_BUTTON_TOGGLE',manualId,false);
            }
        }
        fit() {
            if (!this.link.active && !this.shortcut) return;
            const f=this.frame;
            const folded=this.link.panel.folded;
            const screen=screenSize();
            const ui=Number(window.screenHeight) || screen;
            const desired=Math.max(.92,Math.min(2.25,(ui>=540?ui:screen)/1080));
            // The SPB reserves room for the report. sendRect advertises only
            // the visible part, so a folded window cannot block cockpit clicks.
            const iconSize=Math.max(38,Math.round(36*desired));
            const width=this.shortcut?iconSize+'px':folded?Math.round(376*desired)+'px':'none';
            if (f.style.maxWidth!==width) f.style.maxWidth=width;
            const size=this.root.clientWidth;
            const scale=this.shortcut?desired:Math.max(.85,Math.min(desired,(size||screen*.5)/(folded?354:500)));
            const max=Math.max(305,Math.floor(screen*.90));
            const mini=this.root.classList.contains('thr-idle');
            const h=this.shortcut?iconSize:folded?Math.round((mini?104:208)*scale)
                :Math.min(max,this.height || Math.max(630,Math.round(792*scale)));
            const key=[size,h,scale,folded,this.shortcut].join(':');
            if (this.lastSize===key) return;
            this.lastSize=key;
            this.link.panel.scale=scale;
            this.root.style.setProperty('--s',String(scale));
            f.style.setProperty('--thr-height',h+'px');
            if (f.sendRect) f.sendRect();
        }
        initHandles() {
            const g=this.link.panel.get, f=this.frame;
            // Move the native panel, not a child inside its small viewport.
            // The shortcut shares the panel position but doubles as a button.
            if (typeof DragDropHandler!=='undefined') {
                this.drags=[this.root.querySelector('.thr-place'),g('shortcut')].map(handle=>{
                    const icon=handle===g('shortcut');
                    const drag=new DragDropHandler(f,{dragElement:handle,handleByGame:true});
                    let start;
                    drag.OnDragStart(e=>{
                        this.keep();
                        this.iconDragged=false;
                        start=e;
                        f.isDragging=true;
                        if (f.attached && f.detachPanel) f.detachPanel();
                    });
                    const moved=e=>{
                        if (!icon || !start || this.iconDragged) return;
                        // The local pointer can stay fixed when the entire view
                        // follows it, so check both screen and client positions.
                        this.iconDragged=Math.abs(e.clientX-start.clientX)>4 || Math.abs(e.clientY-start.clientY)>4 ||
                            Math.abs(e.screenX-start.screenX)>4 || Math.abs(e.screenY-start.screenY)>4;
                    };
                    drag.OnDragUpdate(moved);
                    drag.OnDragEnd(e=>{
                        moved(e);
                        start=null;
                        f.isDragging=false;
                        if (f.sendRect) f.sendRect();
                        // A drag can end with a synthesized click. Only suppress
                        // that click, never the next keyboard activation.
                        if (this.iconDragged) setTimeout(()=>{this.iconDragged=false;},0);
                    });
                    return drag;
                });
            }
            // sendRect also sends UPDATE_PANEL_HEIGHT in MSFS. Recreating the
            // native surface on every mousemove can blank it until mouseup.
            // Keep that surface steady and preview the size entirely in HTML.
            const guide=g('guide'),grip=g('grip');
            const limit=h=>Math.round(Math.max(305,Math.min(h,Math.floor(screenSize()*.90))));
            const change=height=>{
                this.height=limit(height);
                this.resize();
            };
            this.begin=e=>{
                if (e.button!==0 || this.motion) return;
                e.preventDefault();
                e.stopPropagation();
                const start=e.clientY, h=f.getBoundingClientRect().height;
                this.root.classList.add('thr-sizing');
                this.motion=ev=>{
                    const next=limit(h+ev.clientY-start);
                    if (this.pendingHeight===next) return;
                    this.pendingHeight=next;
                    guide.hidden=false;
                    guide.style.top=Math.min(this.root.clientHeight-3,next-3)+'px';
                    guide.firstElementChild.textContent=(next>h?'↓ ':next<h?'↑ ':'')+next+' px';
                };
                window.addEventListener('mousemove',this.motion,true);
                window.addEventListener('mouseup',this.end,true);
                window.addEventListener('keydown',this.cancelSize,true);
                window.addEventListener('blur',this.end);
            };
            this.end=e=>{
                if (!this.motion) return;
                window.removeEventListener('mousemove',this.motion,true);
                window.removeEventListener('mouseup',this.end,true);
                window.removeEventListener('keydown',this.cancelSize,true);
                window.removeEventListener('blur',this.end);
                this.root.classList.remove('thr-sizing');
                guide.hidden=true;
                const height=this.pendingHeight;
                this.pendingHeight=this.motion=null;
                if (height && e && e.type==='mouseup') change(height);
            };
            this.cancelSize=e=>{
                if (e.key!=='Escape') return;
                e.preventDefault();
                e.stopPropagation();
                this.end();
            };
            this.resizeKey=e=>{
                if (e.key!=='ArrowDown' && e.key!=='ArrowUp') return;
                e.preventDefault();
                change(f.getBoundingClientRect().height+(e.key==='ArrowDown'?30:-30));
            };
            grip.addEventListener('mousedown',this.begin);
            grip.addEventListener('keydown',this.resizeKey);
        }
        disconnectedCallback() {
            if (this.link) {
                this.hide();
                if (this.auto) this.notify('popup-offline');
                if (this.drags) this.drags.forEach(d=>d.release());
                if (this.observer) this.observer.disconnect();
                if (this.resizeObserver) this.resizeObserver.disconnect();
                if (this.bus) this.bus.unregister();
                if (this.toolbar) this.toolbar.unregister();
                this.frame.removeEventListener('panelActive',this.activate);
                this.frame.removeEventListener('panelInactive',this.deactivate);
                window.removeEventListener('resize',this.resize);
                const g=this.link.panel.get;
                g('grip').removeEventListener('mousedown',this.begin);
                g('grip').removeEventListener('keydown',this.resizeKey);
                g('toggle').removeEventListener('click',this.switchMode);
                g('exit').removeEventListener('click',this.dismiss);
                g('minimize').removeEventListener('click',this.minimize);
                g('shortcut').removeEventListener('click',this.restore);
                this.link=null;
            }
            super.disconnectedCallback();
        }
    }
    window.customElements.define('ingamepanel-threshold-lr',IngamePanelThresholdLR);
    checkAutoload();
})();
