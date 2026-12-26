// Optional, read-only smoke test against a running MSFS 2024 instance.
// No data is set, no sim controls are sent and no user flight path is logged.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <SimConnect.h>
#include <cstdio>
#include <cstring>
#include <cmath>
#include "../recorder/facilities.hpp"

using namespace threshold;
static unsigned frames, lists, runways, ends, errors;
static bool done, installed, current, replied;
static int flying = -1, camera = -1;
static bool stopped = true;
static unsigned groundChecks;
static ULONGLONG firstCheck, lastCheck;
static double start = -1, last;

static void CALLBACK receive(SIMCONNECT_RECV* packet, DWORD size, void*) {
    switch (packet->dwID) {
    case SIMCONNECT_RECV_ID_OPEN: {
        auto* v = static_cast<SIMCONNECT_RECV_OPEN*>(packet);
        printf("SimConnect %lu.%lu; application %lu.%lu\n", v->dwSimConnectVersionMajor,
               v->dwSimConnectVersionMinor, v->dwApplicationVersionMajor, v->dwApplicationVersionMinor);
        break;
    }
    case SIMCONNECT_RECV_ID_EXCEPTION: {
        auto* e = static_cast<SIMCONNECT_RECV_EXCEPTION*>(packet);
        printf("Exception %lu, send %lu, index %lu\n", e->dwException, e->dwSendID, e->dwIndex);
        ++errors;
        break;
    }
    case SIMCONNECT_RECV_ID_SYSTEM_STATE: {
        auto* state = static_cast<SIMCONNECT_RECV_SYSTEM_STATE*>(packet);
        flying = int(state->dwInteger);
        printf("Sim state=%d\n",flying);
        break;
    }
    case SIMCONNECT_RECV_ID_COMM_BUS: {
        auto* response = static_cast<SIMCONNECT_RECV_COMM_BUS*>(packet);
        if (response->uEventID == 5 && size>sizeof(*response)) {
            char msg[256] = {};
            unsigned available = size-sizeof(*response)+1;
            memcpy(msg,response->rgData, available>255 ? 255 : available);
            printf("WASM reply: %s\n",msg);
            replied = true;
            char expected[32];
            snprintf(expected,sizeof(expected),"\"columns\":%u",columnCount);
            installed = strstr(msg,"\"name\":\"Landing Rate\"") && strstr(msg,"\"sim\":1")
                && strstr(msg,expected) && strstr(msg,"\"error\":0");
            current = installed && strstr(msg,"\"airportQuery\":\"icao\"") &&
                strstr(msg,"\"version\":\"0.1.1\"") && strstr(msg,"\"runways\":");
        }
        break;
    }
    case SIMCONNECT_RECV_ID_SIMOBJECT_DATA: {
        auto* e = static_cast<SIMCONNECT_RECV_SIMOBJECT_DATA*>(packet);
        if (e->dwRequestID == 7) {
            double values[3];
            if (size < sizeof(*e)-sizeof(DWORD)+sizeof(values) || e->dwDefineCount != 3) {
                stopped=false;
                break;
            }
            memcpy(values,&e->dwData,sizeof(values));
            lastCheck=GetTickCount64();
            if (!groundChecks++) firstCheck=lastCheck;
            if (values[0]==0 || !(std::abs(values[1])<.5) || values[2]!=0) stopped=false;
            break;
        }
        if (e->dwRequestID == 6) {
            camera = int(e->dwData);
            printf("Camera state=%d\n",camera);
            break;
        }
        if (size < sizeof(*e) - sizeof(DWORD) + sizeof(Frame) || e->dwDefineCount != columnCount) {
            if (!errors++) printf("Telemetry size mismatch: %lu bytes, %lu fields\n", size, e->dwDefineCount);
            break;
        }
        Frame f;
        memcpy(&f, &e->dwData, sizeof(f));
        if (!frames++) {
            start = f.time;
            printf("Telemetry: %lu columns, valid position=%d, valid clock=%d, CG offset %.1f ft\n",
                   e->dwDefineCount, abs(f.lat) <= 90 && abs(f.lon) <= 180,
                   f.time >= 0 && f.zulu >= 0 && f.zulu <= 86400, f.agl - f.clearance);
        }
        last = f.time;
        break;
    }
    case SIMCONNECT_RECV_ID_AIRPORT_LIST: {
        auto* a = static_cast<SIMCONNECT_RECV_AIRPORT_LIST*>(packet);
        const auto header = sizeof(*a)-sizeof(a->rgData);
        if (size<header || a->dwArraySize>(size-header)/sizeof(a->rgData[0])) {
            puts("Unexpected airport list layout.");
            ++errors;
            break;
        }
        unsigned usable = 0;
        for (DWORD i=0; i<a->dwArraySize; ++i) {
            SIMCONNECT_DATA_FACILITY_AIRPORT src;
            std::memcpy(&src, reinterpret_cast<const char*>(packet)+header+i*sizeof(src), sizeof(src));
            if (src.Ident[0] && location(src.Latitude,src.Longitude)) ++usable;
        }
        printf("Nearby: %lu airports (%u readable), %lu bytes (%zu bytes/entry)\n", a->dwArraySize,
               usable, size, sizeof(SIMCONNECT_DATA_FACILITY_AIRPORT));
        if (!usable && a->dwArraySize) ++errors;
        lists += a->dwArraySize;
        break;
    }
    case SIMCONNECT_RECV_ID_FACILITY_DATA: {
        auto* d = static_cast<SIMCONNECT_RECV_FACILITY_DATA*>(packet);
        DWORD bytes = size - (sizeof(*d) - sizeof(DWORD));
        printf("Facility req=%lu id=%lu parent=%lu type=%lu i=%lu/%lu bytes=%lu ",
               d->UserRequestId,d->UniqueRequestId, d->ParentUniqueRequestId, d->Type, d->ItemIndex, d->ListSize, bytes);
        if (d->Type == SIMCONNECT_FACILITY_DATA_RUNWAY && bytes >= sizeof(RunwayData)) {
            RunwayData r;
            memcpy(&r, &d->Data, sizeof(r));
            std::vector<Runway> parsed;
            addRunway(parsed, "KJFK", r, 0, 0);
            if (parsed.size()==2) {
                printf("RWY %s/%s length=%.0f m, true heading=%.1f",parsed[0].name,parsed[1].name,
                       r.lengthM,r.heading);
                ++runways;
            } else {
                printf("Invalid runway geometry");
                ++errors;
            }
        } else if (d->Type == SIMCONNECT_FACILITY_DATA_PAVEMENT && bytes >= sizeof(Pavement)) {
            Pavement p;
            memcpy(&p, &d->Data, sizeof(p));
            printf("Runway threshold %.1f m, enabled=%d", p.lengthM, p.enabled);
            ++ends;
        }
        puts("");
        break;
    }
    case SIMCONNECT_RECV_ID_FACILITY_DATA_END:
        if (static_cast<SIMCONNECT_RECV_FACILITY_DATA_END*>(packet)->RequestId==3) done=true;
        break;
    }
}

int main(int argc, char** argv) {
    const bool parked = argc == 2 && !std::strcmp(argv[1],"--parked");
    const bool stateOnly = parked || (argc == 2 && !std::strcmp(argv[1],"--state"));
    HANDLE sim = nullptr;
    const HRESULT hr = SimConnect_Open(&sim, "Landing Rate / read-only SDK test", nullptr, 0, nullptr,
                                       SIMCONNECT_OPEN_CONFIGINDEX_LOCAL);
    if (FAILED(hr)) {
        printf("Local SimConnect not available (HRESULT 0x%08lX).\n", (DWORD)hr);
        return 2;
    }
    auto sent = [&](const char* operation) {
        DWORD seq = 0;
        SimConnect_GetLastSentPacketID(sim,&seq);
        printf("send %lu: %s\n",seq,operation);
    };
    if (!stateOnly) {
        for (auto c : columns)
            if (FAILED(SimConnect_AddToDataDefinition(sim, 1, c.name, c.unit))) {
                printf("Could not define '%s'\n",c.name);
                ++errors;
            }
        for (auto field : facilityFields)
            if (FAILED(SimConnect_AddToFacilityDefinition(sim, airportDef, field))) ++errors;
        SimConnect_RequestDataOnSimObject(sim, 1, 1, SIMCONNECT_OBJECT_ID_USER_AIRCRAFT, SIMCONNECT_PERIOD_SIM_FRAME);
        SimConnect_RequestFacilitiesList_EX1(sim, SIMCONNECT_FACILITY_LIST_TYPE_AIRPORT, 2);
        sent("nearby airports");
        requestAirport(sim,3,"KJFK");
        sent("KJFK full request 3");
    }
    SimConnect_AddToDataDefinition(sim,3,"CAMERA STATE","Enum",SIMCONNECT_DATATYPE_INT32);
    SimConnect_RequestDataOnSimObject(sim,6,3,SIMCONNECT_OBJECT_ID_USER_AIRCRAFT,SIMCONNECT_PERIOD_ONCE);
    sent("camera");
    if (parked) {
        SimConnect_AddToDataDefinition(sim,4,"SIM ON GROUND","bool");
        SimConnect_AddToDataDefinition(sim,4,"GROUND VELOCITY","knots");
        SimConnect_AddToDataDefinition(sim,4,"IS SLEW ACTIVE","bool");
        SimConnect_RequestDataOnSimObject(sim,7,4,SIMCONNECT_OBJECT_ID_USER_AIRCRAFT,SIMCONNECT_PERIOD_SIM_FRAME);
    }
    SimConnect_RequestSystemState(sim,4,"Sim");
    SimConnect_SubscribeToCommBusEvent(sim,5,"THRESHOLD_LR_HEALTH_V1");
    auto timeout = GetTickCount64() + 9000;
    ULONGLONG nextPing = 0;
    while (GetTickCount64() < timeout &&
           (!replied || flying<0 || camera<0 || (parked && lastCheck-firstCheck<1750) ||
            (!stateOnly && (!done || !lists || frames < 20)))) {
        if (!replied && GetTickCount64()>=nextPing) {
            SimConnect_CallCommBusEvent(sim,"THRESHOLD_LR_REQUEST_V1",
                SIMCONNECT_COMM_BUS_BROADCAST_TO_WASM,5,"ping");
            nextPing=GetTickCount64()+1000;
        }
        SimConnect_CallDispatch(sim, receive, nullptr);
        Sleep(10);
    }
    SimConnect_Close(sim);
    if (parked) {
        const bool stationary=stopped && groundChecks>=10 && lastCheck-firstCheck>=1750;
        printf("Stationary on ground: %s (%u checks)\n",stationary?"yes":"no",groundChecks);
        if (!stationary) return 3;
    }
    if (stateOnly) return flying<0 || camera<0 || !replied || errors;
    printf("Frames=%u dt=%.3fs, airports=%u runways=%u ends=%u errors=%u\n",
           frames, frames ? last-start : 0, lists, runways, ends, errors);
    if (!installed) puts("No healthy Landing Rate WASM reply.");
    if (replied && !current) puts("In-memory recorder did not report a healthy version 0.1.1 and ICAO reader.");
    if (!flying && (!frames || !lists)) puts("Menu: live aircraft / nearby airports still require a flight.");
    return errors || !current || !done || !runways || ends != 2 * runways ||
        flying < 0 || (flying && (!frames || !lists));
}
