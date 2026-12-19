(function () {
    'use strict';

    // One row per reading. All numbers come from the first contact.
    const icons={
        normal:'M2 2l2.5 1 2 3.5 5 1.6-1.8-6 2.3.8 4.6 7 4 1.4c3 1 2 4-.7 3.3L4 10zM2 20h20M6 17h1m8 0h1',
        vertical:'M12 2v19M6 15l6 6 6-6M6 3h12',
        load:'M3 17a9.5 9.5 0 1 1 18 0l-1 2H4zM12 15l4.5-6M6 12h1m5-6v1m5 5h1',
        bounce:'M12 2v20M7 7l5-5 5 5M7 17l5 5 5-5'
    };
    const num=(v,p=0)=>v==null || !Number.isFinite(v)?'—':v.toFixed(p).replace('-','−');
    const row=(icon,name,value,unit,tip)=>
        '<div class="thr-line thr-line-'+icon+'" title="'+tip+'">'+
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+icons[icon]+'"/></svg>'+
        '<span>'+name+'</span><b>'+value+'</b>'+(unit && value!=='—'?'<small>'+unit+'</small>':'')+'</div>';
    function content(r,phase) {
        const empty=msg=>'<div class="thr-card-empty">'+msg+'</div>';
        if (!r) return empty(phase);
        const td=r.touches[0];
        if (!td) return empty(r.kind==='missed'?'Go-around · No TD':'Recording approach');
        // "Absolute" is the reference frame, not Math.abs(). Descent is negative.
        return '<div class="thr-card-values">'+
            row('normal',td.source==='fit'?'REL V/S (est.)':'REL V/S',num(td.rate),'fpm','Runway-relative touchdown rate')+
            row('vertical','ABS V/S',num(td.vs),'fpm','World vertical speed immediately before touchdown')+
            row('load','G FORCE',num(td.g,2),'G','Peak G within 1.5 s of first touchdown')+
            row('bounce','BOUNCES',num(Math.max(0,r.contacts-1)),'','Additional contacts in this landing')+'</div>';
    }
    function label(r,fallback) {
        if (!r || !r.touches.length || r.kind==='touchgo') return fallback;
        if (r.contacts>1) return 'Bounced';
        const td=r.touches[0];
        if (td.rate==null) return fallback;
        if (td.rate < -360 || td.g >= 1.5) return 'Firm';
        return td.rate > -150 && td.g < 1.2 ? 'Soft' : 'Standard';
    }
    window.ThresholdLRCard={content,label};
})();
