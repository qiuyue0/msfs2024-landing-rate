// Exercise the shipped WASM binary via its actual SDK imports, callbacks and
// byte layouts. Only the simulator's host side is replaced. No second estimator.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WASI } from 'node:wasi';

const binary = fs.readFileSync(new URL('../build/Threshold.wasm', import.meta.url));
const compiled = new WebAssembly.Module(binary);
const runRoot = fileURLToPath(new URL('../build/', import.meta.url));
const temporary = new Set();
function fixtureDir() {
  const dir = fs.mkdtempSync(runRoot+'test-');
  temporary.add(dir);
  return dir;
}
// A test may reopen a logbook in another module after close(). Retain only
// this process's fixtures until the last test (or preview export) finishes.
process.once('exit',()=>{
  for (const dir of temporary) {
    for (const name of fs.readdirSync(dir)) {
      if (/^threshold-(?:\d{1,2}\.dat|hz\.txt)$/.test(name)) fs.unlinkSync(dir+'/'+name);
    }
    if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
  }
});

export const nm = 1852 / .3048;
export const strip = {
  airport: 'DEMO', lat: 40, lon: -100, elevation: 10, heading: 180,
  length: 3300, width: 60, primary: 18, secondary: 36, mainSuffix: 2, otherSuffix: 1,
  primaryOffset: 0, secondaryOffset: 0,
};

// Direct geodesic to first order; input distances in feet.
export function at(s, d = 0, r = strip, reverse = false) {
  const a = r.lat * Math.PI / 180;
  const k = 1 - .0066943799901413165 * Math.sin(a) ** 2;
  const meridian = 6378137 * (1 - .0066943799901413165) / k ** 1.5;
  const parallel = 6378137 / Math.sqrt(k) * Math.cos(a);
  const heading = (r.heading + (reverse ? 180 : 0)) * Math.PI / 180;
  const x = s * .3048 - r.length / 2 + (reverse ? r.secondaryOffset : r.primaryOffset);
  return {
    lat: r.lat + (x * Math.cos(heading) - d * .3048 * Math.sin(heading)) / meridian * 180 / Math.PI,
    lon: r.lon + (x * Math.sin(heading) + d * .3048 * Math.cos(heading)) / parallel * 180 / Math.PI,
    track: (r.heading + (reverse ? 180 : 0)) % 360,
  };
}

export class Simulator {
  constructor({ runways = [strip], dir = fixtureDir(), defer = false } = {}) {
    this.dir = dir;
    this.runways = runways;
    this.defer = defer;
    this.columns = [];
    this.fields = [];
    this.messages = [];
    this.popups = [];
    this.updates = [];
    this.requests = [];
    this.events = {};
    this.t = 0;
    this.flog = [];
    const wasi = new WASI({
      version: 'preview1',
      preopens: { '.': dir, '/work': dir },
    });
    const host = wasi.wasiImport;
    const env = {
      fsCommBusRegister: (name, index, ctx) => {
        assert.equal(this.str(name), 'THRESHOLD_LR_REQUEST_V1');
        this.command = this.w.__indirect_function_table.get(index);
        this.context = ctx;
        return 1;
      },
      fsCommBusUnregisterOneEvent: () => 1,
      fsCommBusCall: (event, ptr, len, flags) => {
        const topic=this.str(event);
        if (topic==='THRESHOLD_LR_LANDING_V1' || topic==='THRESHOLD_LR_LANDING_UPDATE_V1') {
          assert.equal(flags,1);
          assert.ok(len<1024,'card must not carry a track');
          const queue=topic==='THRESHOLD_LR_LANDING_V1'?this.popups:this.updates;
          queue.push(JSON.parse(this.str(ptr,len)));
          return 1;
        }
        const ping = topic==='THRESHOLD_LR_HEALTH_V1';
        if (!ping) assert.equal(topic, 'THRESHOLD_LR_RESPONSE_V1');
        assert.equal(flags,ping?8:1);
        assert.ok(len < 8192, 'oversize CommBus message');
        this.messages.push(JSON.parse(this.str(ptr, len)));
        return 1;
      },
      SimConnect_Open: ptr => {this.bytes().writeBigUInt64LE(1n, ptr); return 0;},
      SimConnect_Close: () => 0,
      SimConnect_AddToDataDefinition: (_,id,n,u,t) => {
        assert.equal(t,4);
        this.columns.push([this.str(n),this.str(u)]);
        return 0;
      },
      SimConnect_AddToFacilityDefinition: (_,id,field) => {this.fields.push(this.str(field)); return 0;},
      SimConnect_RequestDataOnSimObject: (_,req,def,user,period) => {
        assert.equal(user,0);
        assert.equal(period,3);
        this.req = req;
        this.def = def;
        return 0;
      },
      SimConnect_SubscribeToSystemEvent: (_,id,name) => {this.events[this.str(name)]=id; return 0;},
      SimConnect_CallDispatch: (_,index,ctx) => {
        assert.ok(!this.dispatch,'WASM dispatch registered twice');
        this.dispatch = this.w.__indirect_function_table.get(index);
        this.ctx = ctx;
        return 0;
      },
      SimConnect_RequestFacilitiesList_EX1: (_,type,id) => {
        assert.equal(type,0);
        this.requests.push({id});
        return 0;
      },
      SimConnect_RequestFacilityData: (_,def,id,code,region) => {
        assert.equal(def,2);
        assert.equal(this.str(region),'');
        assert.match(this.str(code),/^[A-Z0-9-]{1,8}$/);
        this.requests.push({id,code:this.str(code)});
        return 0;
      },
    };
    const instance = new WebAssembly.Instance(compiled,{
      env, wasi_snapshot_preview1: {
        ...host,
        commit_pages: (_,to) => {
          const add = to - this.bytes().length / 65536;
          if (add > 0) this.w.memory.grow(add);
          return 0;
        },
        path_open: (...args) => {
          const [fd,,ptr,size] = args;
          const name = this.str(ptr,size);
          // The SDK's libc passes MSFS's \work\ paths, Node WASI uses relative paths.
          if (/^[/\\]?work[/\\]/.test(name)) {
            const short = name.replace(/^[/\\]?work[/\\]/,'');
            args[2] += size-short.length;
            args[3] = short.length;
          }
          const rc = host.path_open(...args);
          this.flog.push({fd,name,rc});
          return rc;
        }
      }
    });
    this.w = instance.exports;
    wasi.initialize(instance);
    this.w.__wasm_call_ctors();
    this.w.module_init();
    this.buf = this.w.malloc(8192);
    assert.equal(this.columns.length,24);
    assert.equal(typeof this.w.GetExtensionVersion,'function');
    assert.equal(typeof this.dispatch,'function');
  }

  bytes() {return Buffer.from(this.w.memory.buffer);}
  str(p, n) {
    const bytes = this.bytes();
    return bytes.toString('utf8', p, n === undefined ? bytes.indexOf(0,p) : p+n).replace(/\0+$/,'');
  }
  packet(type, data, fill = null, extra = 0) {
    const size = 12 + data.length*4 + extra;
    const b = this.bytes().subarray(this.buf,this.buf+size);
    b.fill(0);
    [size,1,type,...data].forEach((v,i)=>b.writeUInt32LE(v,i*4));
    if (fill) fill(b,12+data.length*4);
    this.dispatch(this.buf,size,this.ctx);
  }
  event(name,value = 0) {
    assert.ok(this.events[name]);
    this.packet(/Loaded/.test(name) ? 6 : 4,[0,this.events[name],value]);
  }
  flush() {
    while (this.requests.length) {
      const {id,code} = this.requests.shift();
      if (!code) {
        const rows = [...new Map(this.runways.map(r=>[r.airport,r])).values()];
        this.packet(18,[id,rows.length,0,1],(b,pos) => {
          for(const a of rows) {
            b.write(a.airport,pos,'ascii');
            [a.lat,a.lon,a.elevation].forEach((v,i)=>b.writeDoubleLE(v,pos+12+i*8));
            pos += 36;
          }
        },36*(rows.length+1)); // MSFS 1.9 includes padding for one extra airport
      } else {
        const rows = this.runways.filter(r=>r.airport===code);
        this.packet(28,[id,0,0,0,0,0xffffffff,0xffffffff,rows.length]);
        rows.forEach((r,i)=>{
          const key = 1+3*i;
          this.packet(28,[id,key,0,1,1,i,rows.length],(b,p) => {
            [r.lat,r.lon,r.elevation*.3048].forEach((v,j)=>b.writeDoubleLE(v,p+j*8));
            [r.heading,r.length,r.width].forEach((v,j)=>b.writeFloatLE(v,p+24+j*4));
            [r.primary,r.mainSuffix,r.secondary,r.otherSuffix].forEach((v,j)=>b.writeInt32LE(v,p+36+j*4));
          },52);
          [r.primaryOffset,r.secondaryOffset].forEach((value,k) => {
            this.packet(28,[id,key+1+k,key,23,0,0xffffffff,0xffffffff],(b,p)=>{
              b.writeFloatLE(value,p); b.writeInt32LE(value>0?1:0,p+4);
            },8);
          });
        });
        this.packet(29,[id]);
      }
    }
  }
  frame(f={}) {
    const { dt=1/60, time=this.t+dt, zulu=28100+time, s=-4000, d=0, r=strip, reverse=false,
      h=100, ground=h<=0, surface=r.elevation, agl=h+8, alt=surface+agl,
      track, vy=ground?0:-8, gs=130, ias=gs+4, pitch=2, bank=0, g=1,
      normal=0, tdLat=0, tdLon=0, slew=false, wind=8, windFrom=140, heading, beta=-3.2 } = f;
    this.t = time;
    const pos = at(s,d,r,reverse);
    const data = [time,zulu,pos.lat,pos.lon,track??pos.track,alt,h,agl,vy,gs,ias,-pitch,-bank,g,
                  +ground,+ground,+slew,normal,tdLat,tdLon,wind,windFrom,heading??pos.track,beta];
    this.packet(8,[this.req,0,this.def,0,1,1,data.length],(b,p)=>{
      data.forEach((v,i)=>b.writeDoubleLE(v,p+i*8));
    },data.length*8);
    if (!this.defer) this.flush();
  }
  ask(command) {
    this.messages = [];
    const n = this.bytes().write(command,this.buf,48,'ascii');
    this.command(this.buf,n,this.context);
    return this.messages;
  }
  state() { return this.ask('state')[0]; }
  record(id=this.state().list[0]?.id) {
    const pages=this.ask('get '+id);
    assert.equal(pages[0]?.type,'page','missing report for '+id);
    assert.equal(pages.length,pages[0].pages);
    return {...pages[0].info, samples:pages[0].samples, path:pages.flatMap(p=>p.points.map(
      ([s,d,h,msl,vs,gs,ias,pitch,t,g])=>({s:s/10,d:d/10,h:h/10,msl:msl/10,vs,gs:gs/10,ias:ias/10,pitch:pitch/10,t:t/100,g:g/100})
    ))};
  }
  close() {
    this.w.free(this.buf);
    this.w.module_deinit();
  }
}
