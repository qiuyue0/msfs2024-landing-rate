#pragma once

#include "record.hpp"

namespace threshold {

// Touchdown normal speed is a latch, not live vertical speed. It may still
// describe a different flight on the first ground frame, or update a frame late.
class ContactWindow {
    struct Observation { double time, agl, surface; };
    std::deque<Observation> air;
    double next = 0;
    Frame baseline{};
    double start = -1;

    void estimate(const Frame& f, Touch& td) const {
        // Fit d(clearance)/dt on airborne data only. Dividing by the normal's
        // length projects that closure along the local slope, even downhill.
        if (air.size() < 4 || f.time-air.back().time > .16 ||
            air.back().time-air.front().time < .10 || f.gs < 10) return;
        double st=0, sh=0, sz=0, stt=0, sth=0, stz=0;
        for (const auto& p : air) {
            double t = p.time-f.time;
            st += t; sh += p.agl; sz += p.surface;
            stt += t*t; sth += t*p.agl; stz += t*p.surface;
        }
        double n = air.size(), den = stt-st*st/n;
        if (den < 1e-6) return;
        double closure = (sth-st*sh/n)/den;
        double slope = (stz-st*sz/n)/den/(f.gs*nm/3600.);
        if (closure > 0 || closure < -150 || std::abs(slope) > .35) return;
        for (const auto& p : air) {
            double residual = p.agl - sh/n - closure*(p.time-f.time-st/n);
            if (std::abs(residual) > .55) return; // terrain discontinuity
        }
        td.rate = float(60*closure/std::sqrt(1+slope*slope));
        td.source = Source::Fit;
    }

public:
    void observe(const Frame& f) {
        if (f.onGround) return;
        if (f.time+1e-6 < next) return;
        next = f.time + 1./30;
        air.push_back({f.time, f.agl, f.alt-f.agl});
        while (!air.empty() && f.time-air.front().time > .33) air.pop_front();
    }

    Touch begin(const Frame& lastAir, const Frame& f) {
        Touch td{};
        td.g = float(f.g);
        td.ias = float(f.ias); td.gs = float(f.gs);
        td.pitch = float(-f.pitchDown); td.bank = float(-f.bank);
        td.vs = float(lastAir.ySpeed*60); // explicitly a separate comparison value
        estimate(f, td);
        baseline = lastAir;
        start = f.time;
        update(f, td);
        return td;
    }

    void update(const Frame& f, Touch& td) {
        if (!f.onGround) return;
        // Recorder::rollout debounces the wheels. If an isolated airborne
        // frame didn't start a new contact, keep the original peak window
        // and delayed latch alive, but don't fit a later bounce to that frame.
        air.clear();
        if (start < 0 || f.time-start > 1.5) return;
        if (float(f.g) > td.g) {
            td.g = float(f.g);
            td.peakDelay = float(f.time-start);
        }
        if (td.source == Source::Normal || !(std::abs(f.normal) > 1e-6 && std::abs(f.normal) < 180))
            return;
        const bool changed = std::abs(f.normal-baseline.normal) > 1e-6;
        // Two successive identical rates are valid when the touchdown position
        // also refreshed near this contact. Let a delayed speed latch win first.
        bool newPosition = location(f.tdLat, f.tdLon)
            && (std::abs(baseline.tdLat-f.tdLat) > 1e-8 || std::abs(baseline.tdLon-f.tdLon) > 1e-8);
        if (!changed && newPosition && f.time-start >= .2) {
            auto v = LocalPlane(baseline.lat, baseline.lon).offset(f.tdLat, f.tdLon);
            newPosition = std::hypot(v.east,v.north) < 180;
        } else newPosition = false;
        if (changed || newPosition) {
            td.rate = float(-60*std::abs(f.normal));
            td.source = Source::Normal;
        }
    }
};

} // namespace threshold
