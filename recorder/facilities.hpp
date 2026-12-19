#pragma once

#include "runway.hpp"
#include <deque>

namespace threshold {

constexpr DWORD aircraftDef = 1, airportDef = 2, frameRequest = 1;

// Airports use the ICAO-only API. The EX1 type filter is for V/N/W fixes;
// 'A' returns SIMCONNECT_EXCEPTION_ERROR even for airports present in the sim.
inline HRESULT requestAirport(HANDLE sim, DWORD id, const char* code) {
    return SimConnect_RequestFacilityData(sim, airportDef, id, code, "");
}

// The 2024 ABI has a 9-byte Ident followed by a 3-byte Region. SimConnect's
// flexible arrays include one dummy entry in sizeof(), not an extra header.
static_assert(sizeof(SIMCONNECT_DATA_FACILITY_AIRPORT) == 36);

class Nearby {
    struct Airport {
        char code[10] = {};
        double lat = 0, lon = 0, distance = 0;
    };
    struct Strip {
        DWORD id;
        RunwayData data;
        double threshold[2] = {};
        unsigned count = 0;
    };
    struct Request {
        Airport airport;
        DWORD id;
        double sent;
        std::vector<Strip> strips;
    };
    std::vector<Airport> cached, candidates;
    std::vector<Request> pending;
    std::deque<Airport> queue;
    LocalPlane origin;
    DWORD serial = 50, listId = 0;
    double nextList = 0, nextDetail = 0;
    int listParts = 0;

    double distance(double lat, double lon) const {
        auto p = origin.offset(lat,lon);
        return std::hypot(p.east,p.north)/nm;
    }
    bool known(const char* code) const {
        for (const auto& a : cached) if (!std::strcmp(a.code,code)) return true;
        for (const auto& p : pending) if (!std::strcmp(p.airport.code,code)) return true;
        return false;
    }

    void schedule() {
        std::sort(candidates.begin(), candidates.end(),
                  [](const Airport& a, const Airport& b) { return a.distance < b.distance; });
        queue.clear();
        for (const auto& a : candidates) {
            if (queue.size() == 48) break;
            if (!known(a.code)) queue.push_back(a);
        }
    }

public:
    std::vector<Runway> ends;
    void clear() {
        cached.clear(); candidates.clear(); pending.clear(); queue.clear(); ends.clear();
        nextList = nextDetail = listId = listParts = 0;
        // Keep serial monotone: late messages from a previous flight must not match.
    }

    void update(HANDLE sim, const Frame& f) {
        if (f.slew || f.agl > 11500 || !location(f.lat,f.lon) || !std::isfinite(f.time)) return;
        if (f.time >= nextList) {
            origin = LocalPlane(f.lat,f.lon);
            candidates.clear();
            listParts = 0;
            listId = ++serial;
            for (auto it=cached.begin(); it!=cached.end();) {
                if (distance(it->lat,it->lon) <= 24) { ++it; continue; }
                ends.erase(std::remove_if(ends.begin(),ends.end(),
                    [&](const Runway& r){ return !std::strcmp(r.airport,it->code); }), ends.end());
                it = cached.erase(it);
            }
            HRESULT hr = SimConnect_RequestFacilitiesList_EX1(sim,SIMCONNECT_FACILITY_LIST_TYPE_AIRPORT,listId);
            nextList = f.time + (FAILED(hr) || ends.empty() ? 6 : 25);
        }
        if (f.time < nextDetail) return;
        nextDetail = f.time+.12;
        pending.erase(std::remove_if(pending.begin(),pending.end(),
                        [&](const Request& p){return f.time-p.sent > 12;}), pending.end());
        if (!queue.empty() && pending.size() < 4) {
            Airport a = queue.front();
            queue.pop_front();
            if (known(a.code)) return;
            DWORD id = ++serial;
            if (SUCCEEDED(requestAirport(sim,id,a.code)))
                pending.push_back({a,id,f.time,{}});
        }
    }

    void list(const SIMCONNECT_RECV_AIRPORT_LIST& pkt, DWORD bytes) {
        const size_t header = sizeof(pkt)-sizeof(pkt.rgData);
        if (pkt.dwRequestID != listId || bytes < header ||
            pkt.dwArraySize > (bytes-header)/sizeof(pkt.rgData[0])) return;
        auto* raw = reinterpret_cast<const unsigned char*>(&pkt) + header;
        for (DWORD i=0; i<pkt.dwArraySize; ++i) {
            SIMCONNECT_DATA_FACILITY_AIRPORT src;
            std::memcpy(&src, raw+i*sizeof(src), sizeof(src));
            if (!location(src.Latitude,src.Longitude) || !src.Ident[0]) continue;
            double d = distance(src.Latitude,src.Longitude);
            if (!(d <= 18)) continue;
            Airport a;
            bool valid = true;
            for (int j=0; j<8 && src.Ident[j] && src.Ident[j]!=' '; ++j) {
                char c = src.Ident[j];
                if (!(('A'<=c && c<='Z') || ('0'<=c && c<='9') || c=='-')) valid=false;
                a.code[j]=c;
            }
            if (!valid || !a.code[0]) continue;
            a.lat=src.Latitude; a.lon=src.Longitude; a.distance=d;
            candidates.push_back(a);
        }
        if (++listParts >= int(pkt.dwOutOf) || pkt.dwEntryNumber+1 == pkt.dwOutOf) schedule();
    }

    void data(const SIMCONNECT_RECV_FACILITY_DATA& pkt, DWORD bytes) {
        constexpr unsigned header = sizeof(pkt) - sizeof(pkt.Data);
        for (auto& p : pending) {
            if (p.id != pkt.UserRequestId) continue;
            if (pkt.Type == SIMCONNECT_FACILITY_DATA_RUNWAY && bytes >= header+sizeof(RunwayData)) {
                Strip strip{};
                strip.id = pkt.UniqueRequestId;
                std::memcpy(&strip.data,&pkt.Data,sizeof(strip.data));
                p.strips.push_back(strip);
            } else if (pkt.Type == SIMCONNECT_FACILITY_DATA_PAVEMENT && bytes >= header+sizeof(Pavement)) {
                // Non-list children share a type; their order is the definition order.
                for (auto& s : p.strips) if (s.id == pkt.ParentUniqueRequestId && s.count<2) {
                    Pavement pavement;
                    std::memcpy(&pavement, &pkt.Data, sizeof(pavement));
                    s.threshold[s.count++] = pavement.enabled ? pavement.lengthM : 0;
                    break;
                }
            }
            return;
        }
    }

    void end(DWORD id) {
        for (auto it=pending.begin(); it!=pending.end(); ++it) {
            if (it->id != id) continue;
            for (const auto& r : it->strips)
                addRunway(ends, it->airport.code, r.data, r.threshold[0], r.threshold[1]);
            cached.push_back(it->airport);
            pending.erase(it);
            return;
        }
    }
};

} // namespace threshold
