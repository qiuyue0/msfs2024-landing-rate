#define NOMINMAX
#include <MSFS/MSFS.h>
#include <MSFS/MSFS_WindowsTypes.h>
#include <MSFS/MSFS_CommBus.h>
#include <SimConnect.h>

#include "facilities.hpp"
#include "wire.hpp"

namespace threshold {

enum Event : DWORD { Pause = 1, FlightLoaded, AircraftLoaded, Relocated, SimState };

struct Module {
    HANDLE sim = 0;
    Nearby nearby;
    Recorder recorder;
    bool running = true, paused = false, skipGap = false, replay = false;
    bool popupReady = false, popupShown = false;
    unsigned error = 0, frames = 0;
    double retry = 0, lastTime = -1, pauseOffset = 0;
    void resetFlight() {
        recorder.reset();
        nearby.clear();
        pauseOffset = 0;
        lastTime = -1;
        skipGap = false;
    }
    void input(Frame f) {
        ++frames;
        if (replay || !running || paused) return;
        if (skipGap && lastTime >= 0 && f.time>lastTime) pauseOffset += f.time-lastTime;
        skipGap = false;
        if (lastTime >= 0 && f.time < lastTime) resetFlight();
        lastTime = f.time;
        f.time -= pauseOffset;
        nearby.update(sim,f);
        const auto& live = recorder.live;
        const unsigned contacts = live.contacts;
        const auto first = live.touch[0];
        const bool known = live.length > 0;
        recorder.feed(f,nearby.ends);
        if (!live.contacts || !recorder.book.popup) return;

        // Open on the first ground frame, independently of the log sample
        // rate. Subsequent changes refine the card, never open it again.
        const auto& now = live.touch[0];
        if (contacts == live.contacts && known == (live.length > 0) && first.source == now.source &&
            wire::bounded(first.g*100) == wire::bounded(now.g*100)) return;
        std::string compact;
        wire::summary(compact,live,false);
        fsCommBusCall(contacts ? wire::popupUpdate : wire::popupEvent,compact.c_str(),
                      unsigned(compact.size()+1),FsCommBusBroadcast_JS);
    }
    const char* phase() const {
        if (replay) return "replay";
        if (!sim) return "disconnected";
        if (!running) return "menu";
        if (paused) return "paused";
        if (!recorder.ready()) return "waiting";
        if (recorder.live.contacts) return "rollout";
        if (recorder.live.id) return "approach";
        return recorder.airborne() ? "airborne" : "ready";
    }
};

static Module* module = nullptr;

static void send(const std::string& data) {
    fsCommBusCall(wire::response, data.c_str(), unsigned(data.size()+1), FsCommBusBroadcast_JS);
}

static void request(const char* data, unsigned size, void* context) {
    if (!data || !size || size>48 || !module || module!=context) return;
    auto& m = *module;
    auto& rec = m.recorder;
    char cmd[49] = {};
    std::memcpy(cmd,data,size);
    if (!std::strcmp(cmd,"popup-ready")) { m.popupReady=true; return; }
    if (!std::strcmp(cmd,"popup-offline")) { m.popupReady=false; return; }
    if (!std::strcmp(cmd,"popup-shown")) { m.popupShown=true; return; }
    if (!std::strcmp(cmd,"ping")) {
        // A read-only installation check. No track, airport or logbook details
        // are sent to external SimConnect clients.
        char reply[240];
        int n = std::snprintf(reply,sizeof(reply),
            R"({"name":"Landing Rate","version":"0.1.1","airportQuery":"icao","phase":"%s","hz":%u,"sim":%d,"columns":%u,"frames":%u,"runways":%u,"popupReady":%u,"popupShown":%u,"error":%u})",
            m.phase(), rec.book.hz, m.sim != 0, columnCount, m.frames, unsigned(m.nearby.ends.size()/2),
            unsigned(m.popupReady),unsigned(m.popupShown),m.error);
        if (n>0 && unsigned(n)<sizeof(reply))
            fsCommBusCall("THRESHOLD_LR_HEALTH_V1",reply,unsigned(n+1),FsCommBusBroadcast_SimConnect);
        return;
    }
    unsigned value, show, meters = rec.book.runwayMeters, replay = m.replay;
    if (std::sscanf(cmd,"get %u",&value) == 1 && value) {
        if (value == rec.live.id) { wire::report(rec.snapshot(),send); return; }
        Record record;
        if (rec.book.load(value,record)) wire::report(record,send);
        else send(R"({"type":"unavailable","id":)"+std::to_string(value)+"}");
        return;
    } else if (std::sscanf(cmd,"history %u",&value) == 1) {
        wire::history(rec,value,send);
        return;
    } else if (std::sscanf(cmd,"config %u %u %u %u",&value,&show,&meters,&replay) >= 2) {
        if (!value || value>30 || show>1 || meters>1 || replay>1) return;
        if (m.replay != bool(replay)) {
            // Finish any real rollout before ignoring playback. Both edges
            // clear airborne samples, so playback cannot bridge into a flight.
            m.resetFlight();
            m.replay = replay != 0;
        }
        rec.configure(value,show != 0,meters != 0);
    } else if (std::sscanf(cmd,"hz %u",&value) == 1) {
        rec.configure(value,rec.book.popup,rec.book.runwayMeters);
    } else if (std::strcmp(cmd,"state") != 0) return;
    wire::status(rec,m.phase(),m.nearby.ends.size()/2,m.error,send);
}

static void CALLBACK dispatch(SIMCONNECT_RECV* packet, DWORD size, void* context) {
    if (!packet || !module || module != context || size<sizeof(*packet)) return;
    Module& m = *module;
    switch (packet->dwID) {
    case SIMCONNECT_RECV_ID_EVENT:
    case SIMCONNECT_RECV_ID_EVENT_FILENAME: {
        auto& e = *static_cast<SIMCONNECT_RECV_EVENT*>(packet);
        if (e.uEventID == Pause) {
            if (m.paused) m.skipGap = true;
            m.paused = e.dwData != 0;
        } else if (e.uEventID == SimState) {
            if (!m.running) m.skipGap = true;
            m.running = e.dwData != 0;
        } else if (e.uEventID == FlightLoaded || e.uEventID == AircraftLoaded || e.uEventID == Relocated)
            m.resetFlight();
        break;
    }
    case SIMCONNECT_RECV_ID_SIMOBJECT_DATA: {
        auto& e = *static_cast<SIMCONNECT_RECV_SIMOBJECT_DATA*>(packet);
        if (e.dwRequestID == frameRequest && e.dwDefineCount == columnCount &&
            size >= sizeof(e)-sizeof(e.dwData)+sizeof(Frame)) {
            Frame f;
            std::memcpy(&f,&e.dwData,sizeof(f));
            m.input(f);
        }
        break;
    }
    case SIMCONNECT_RECV_ID_AIRPORT_LIST:
        m.nearby.list(*static_cast<SIMCONNECT_RECV_AIRPORT_LIST*>(packet),size);
        break;
    case SIMCONNECT_RECV_ID_FACILITY_DATA:
        m.nearby.data(*static_cast<SIMCONNECT_RECV_FACILITY_DATA*>(packet),size);
        break;
    case SIMCONNECT_RECV_ID_FACILITY_DATA_END:
        m.nearby.end(static_cast<SIMCONNECT_RECV_FACILITY_DATA_END*>(packet)->RequestId);
        break;
    case SIMCONNECT_RECV_ID_EXCEPTION: {
        auto& e = *static_cast<SIMCONNECT_RECV_EXCEPTION*>(packet);
        m.error = unsigned(e.dwException);
        std::printf("[Landing Rate] SimConnect exception %lu (send %lu)\n",e.dwException,e.dwSendID);
        break;
    }
    case SIMCONNECT_RECV_ID_QUIT:
        m.resetFlight();
        m.sim = 0;
        break;
    }
}

static void connect(Module& m) {
    m.retry = 5;
    if (FAILED(SimConnect_Open(&m.sim,"Landing Rate",nullptr,0,0,0))) {
        m.sim = 0;
        return;
    }
    for (const auto& c : columns)
        if (FAILED(SimConnect_AddToDataDefinition(m.sim,aircraftDef,c.name,c.unit)))
            std::printf("[Landing Rate] Cannot define %s\n",c.name);
    for (auto field : facilityFields)
        if (FAILED(SimConnect_AddToFacilityDefinition(m.sim,airportDef,field)))
            std::printf("[Landing Rate] Cannot request %s\n",field);
    SimConnect_SubscribeToSystemEvent(m.sim,Pause,"Pause_EX1");
    SimConnect_SubscribeToSystemEvent(m.sim,FlightLoaded,"FlightLoaded");
    SimConnect_SubscribeToSystemEvent(m.sim,AircraftLoaded,"AircraftLoaded");
    SimConnect_SubscribeToSystemEvent(m.sim,Relocated,"PositionChanged");
    SimConnect_SubscribeToSystemEvent(m.sim,SimState,"Sim");
    // Register exactly once per WASM connection. The simulator drives dispatch.
    if (FAILED(SimConnect_RequestDataOnSimObject(m.sim,frameRequest,aircraftDef,
               SIMCONNECT_OBJECT_ID_USER_AIRCRAFT,SIMCONNECT_PERIOD_SIM_FRAME)) ||
        FAILED(SimConnect_CallDispatch(m.sim,dispatch,&m))) {
        SimConnect_Close(m.sim);
        m.sim = 0;
    }
}

} // namespace threshold

extern "C" {
MSFS_CALLBACK void module_init() {
    using namespace threshold;
    if (module) return;
    module = new Module();
    module->recorder.book.restore();
    if (!fsCommBusRegister(wire::request,request,module))
        std::puts("[Landing Rate] Could not register CommBus listener");
    connect(*module);
}

MSFS_CALLBACK void module_late_update(float dt) {
    using namespace threshold;
    if (module && !module->sim && (module->retry -= dt) <= 0) connect(*module);
}

MSFS_CALLBACK void module_deinit() {
    using namespace threshold;
    if (!module) return;
    fsCommBusUnregisterOneEvent(wire::request,request,module);
    module->recorder.reset();
    if (module->sim) SimConnect_Close(module->sim);
    delete module;
    module = nullptr;
}
}
