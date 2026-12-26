#pragma once

#include "recorder.hpp"
#include <cstdarg>
#include <string>

namespace threshold::wire {

inline constexpr char request[] = "THRESHOLD_LR_REQUEST_V1";
inline constexpr char response[] = "THRESHOLD_LR_RESPONSE_V1";
inline constexpr char popupEvent[] = "THRESHOLD_LR_LANDING_V1";
inline constexpr char popupUpdate[] = "THRESHOLD_LR_LANDING_UPDATE_V1";
inline constexpr unsigned pageSize = 64;
using Send = void (*)(const std::string&);

inline void format(std::string& s, const char* fmt, ...) {
    char buffer[512];
    va_list args;
    va_start(args,fmt);
    int n = std::vsnprintf(buffer, sizeof(buffer), fmt, args);
    va_end(args);
    if (n > 0 && size_t(n) < sizeof(buffer)) s.append(buffer, n);
}

inline int bounded(double x) {
    return std::isfinite(x) ? int(std::round(std::clamp(x, -1.e9, 1.e9))) : 0;
}

inline void summary(std::string& s, const Summary& h, bool full, std::optional<double> slopePct = {}) {
    static const char* kinds[] = {"approach","rollout","landing","missed","touchgo"};
    format(s,R"({"id":%u,"rev":%u,"kind":"%s","airport":"%s","rwy":"%s","zulu":%u,"hz":%u,"rate":)",
           h.id,h.revision,kinds[unsigned(h.kind)],h.airport,h.runway,h.zulu,h.hz);
    if (h.contacts && h.touch[0].source != Source::None) format(s,"%d",bounded(h.touch[0].rate));
    else s += "null";
    if (h.wind >= 0 && std::isfinite(h.wind)) {
        format(s,R"(,"wind":%d,"windFrom":%d,"beta":%.1f)",
               bounded(h.wind), bounded(h.relativeWindFrom), bounded(h.beta*10)/10.);
    }
    format(s,R"(,"contacts":%u)",h.contacts);
    if (slopePct) format(s,R"(,"slopePct":%.2f)",bounded(*slopePct*100)/100.);
    {
        format(s,R"(,"length":%d,"width":%d,"elevation":%d,"touches":[)",
               bounded(h.length),bounded(h.width),bounded(h.elevation));
        // A compact window needs the first contact, never the full trace.
        for (unsigned i=0; i<h.contacts && (full || i==0); ++i) {
            auto& c = h.touch[i];
            if (i) s += ',';
            format(s,R"({"t":%.3f,"peakDelay":%.3f,"s":%d,"d":%.1f,"g":%.2f,"gs":%d,"ias":%d,"pitch":%.1f,"bank":%.1f,"vs":%d,"source":"%s","rate":)",
                   bounded(c.elapsed*1000)/1000.,bounded(c.peakDelay*1000)/1000.,
                   bounded(c.along),bounded(c.right*10)/10.,bounded(c.g*100)/100.,
                   bounded(c.gs),bounded(c.ias),bounded(c.pitch*10)/10.,bounded(c.bank*10)/10.,
                   bounded(c.vs),c.source == Source::Normal ? "normal" : c.source == Source::Fit ? "fit" : "none");
            if (c.source == Source::None) s += "null";
            else format(s,"%d",bounded(c.rate));
            s += '}';
        }
        s += ']';
    }
    s += '}';
}

// Keep the normal one-second poll small. Older pages are requested only
// when browsing history, never by the background recorder or summary card.
inline void entries(std::string& s, const Recorder& rec, unsigned offset) {
    constexpr unsigned batch = 8;
    const unsigned live = rec.live.id ? 1 : 0;
    const unsigned total = unsigned(rec.book.history.size()) + live;
    const unsigned oldest = rec.book.history.empty() ? 0 : rec.book.history.back().info.id;
    format(s,R"(,"total":%u,"oldest":%u,"offset":%u,"list":[)",total,oldest,offset);
    for (unsigned i=offset; i<total && i-offset<batch; ++i) {
        if (i!=offset) s += ',';
        summary(s,live && i==0 ? rec.live : rec.book.history[i-live].info,false);
    }
    s += "]}";
}

inline void history(const Recorder& rec, unsigned offset, Send send) {
    std::string s = R"({"type":"history")";
    entries(s,rec,offset);
    send(s);
}

inline void status(const Recorder& rec, const char* phase, size_t runways, unsigned error, Send send) {
    std::string s;
    format(s,R"({"type":"state","phase":"%s","hz":%u,"actual":%.1f,"active":%u,"runways":%u,"storage":%s,"popup":%s,"runwayMeters":%s,"error":%u)",
           phase,rec.book.hz,rec.effectiveHz,rec.live.id,unsigned(runways),
           rec.book.storeOK ? "true" : "false",rec.book.popup ? "true" : "false",
           rec.book.runwayMeters ? "true" : "false",error);
    entries(s,rec,0);
    send(s);
}

// The logbook keeps every sampled point. For the UI retain exact threshold,
// ground transitions and flare samples, and the extrema in each distance band.
inline std::vector<unsigned> displayIndices(const std::vector<Point>& path) {
    std::vector<unsigned> selected;
    const unsigned n = unsigned(path.size());
    if (!n) return selected;
    unsigned split = 0;
    while (split<n && path[split].s < 0) ++split;
    auto section = [&](unsigned from, unsigned to, unsigned buckets) {
        const unsigned step = std::max(1u, (to-from+buckets-1)/buckets);
        for (unsigned i=from; i<to; i+=step) {
            unsigned end=std::min(i+step,to), lo=i, hi=i;
            unsigned peak=i, minVS=i, maxVS=i;
            for (unsigned j=i; j<end; ++j) {
                const Point& p = path[j];
                if (p.d < path[lo].d) lo = j;
                if (p.d > path[hi].d) hi = j;
                // A brief climb over the runway can fall between lateral
                // extrema. Keep it even on a high or unusually long float.
                if (i>=split) {
                    if (p.h > path[peak].h) peak=j;
                    if (p.vs < path[minVS].vs) minVS=j;
                    if (p.vs > path[maxVS].vs) maxVS=j;
                }
                if ((!p.s && j && path[j-1].s!=0) || (p.t>=-1 && p.t<=3.5) ||
                    (p.h>0 && p.h<55 && p.t > -25) ||
                    (j && (p.h == 0) != (path[j-1].h == 0))) selected.push_back(j);
            }
            selected.push_back(i);
            selected.push_back(lo);
            selected.push_back(hi);
            if (i>=split) {
                selected.push_back(peak);
                selected.push_back(minVS);
                selected.push_back(maxVS);
            }
        }
    };
    section(0,split,200);
    section(split,n,145);
    selected.push_back(n-1);
    std::sort(selected.begin(),selected.end());
    selected.erase(std::unique(selected.begin(),selected.end()),selected.end());
    return selected;
}

inline void report(const Record& record, Send send) {
    auto& info = record.info;
    auto indices = displayIndices(record.points);
    const auto n = unsigned(indices.size());
    const unsigned pages = std::max(1u,(n+pageSize-1)/pageSize);
    std::string s;
    s.reserve(6500);
    for (unsigned page=0; page<pages; ++page) {
        s.clear();
        format(s,R"({"type":"page","id":%u,"rev":%u,"i":%u,"pages":%u,"samples":%u,)",
               info.id,info.revision,page,pages,unsigned(record.points.size()));
        if (!page) {
            s += R"("info":)";
            summary(s,info,true,touchdownSlopePct(record));
            s += ',';
        }
        s += R"("points":[)";
        // Fixed-point tenths for distances, altitude, speeds & pitch; fpm and centiseconds.
        for (unsigned i=page*pageSize; i<std::min(n,(page+1)*pageSize); ++i) {
            auto& p = record.points[indices[i]];
            if (i%pageSize) s += ',';
            format(s,"[%d,%d,%d,%d,%d,%d,%d,%d,%d,%d]", bounded(p.s*10),bounded(p.d*10),
                   bounded(p.h*10),bounded(p.msl*10),bounded(p.vs),bounded(p.gs*10),
                   bounded(p.ias*10),bounded(p.pitch*10),bounded(p.t*100),bounded(p.g*100));
        }
        s += "]}";
        send(s);
    }
}

} // namespace threshold::wire
