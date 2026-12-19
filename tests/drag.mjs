// Minimal stand-in for MSFS's DragDropHandler in the browser preview.
// The shipped UI uses the simulator's native implementation instead.
export class PreviewDrag {
    constructor(frame,{dragElement}) {
        this.handle=dragElement;
        this.begin=down=>{
            if (down.button!==0) return;
            const rect=frame.getBoundingClientRect();
            frame.classList.add('Dragging');
            this.start(down);
            const move=e=>{
                const x=rect.left+e.clientX-down.clientX, y=rect.top+e.clientY-down.clientY;
                frame.style.position='fixed';
                frame.style.left=Math.max(0,Math.min(x,window.innerWidth-rect.width))+'px';
                frame.style.top=Math.max(0,Math.min(y,window.innerHeight-rect.height))+'px';
                this.update(e);
            };
            const up=e=>{
                frame.classList.remove('Dragging');
                document.removeEventListener('mousemove',move);
                document.removeEventListener('mouseup',up);
                this.end(e);
            };
            document.addEventListener('mousemove',move);
            document.addEventListener('mouseup',up);
        };
        dragElement.addEventListener('mousedown',this.begin);
    }
    OnDragStart(fn) { this.start=fn; }
    OnDragUpdate(fn) { this.update=fn; }
    OnDragEnd(fn) { this.end=fn; }
    release() { this.handle.removeEventListener('mousedown',this.begin); }
}
