#pragma once

#include "runway.hpp"
#include <deque>
#include <optional>
#include <utility>

namespace threshold {

constexpr unsigned maxSamples = 30*60*30; // 30 min even at 30 Hz
constexpr unsigned historySize = 100;
constexpr unsigned maxContacts = 12;

enum class Kind : unsigned { Approach, Rollout, Landing, Missed, TouchGo };
enum class Source : unsigned { None, Normal, Fit };

struct Touch {
    float along = 0, right = 0, rate = 0, g = 0;
    float elapsed = 0, peakDelay = 0; // seconds from first TD, then from this contact to peak G
    float gs = 0, ias = 0, pitch = 0, bank = 0, vs = 0;
    Source source = Source::None;
};

struct Summary {
    unsigned id = 0, revision = 0, hz = 0, zulu = 0;
    Kind kind = Kind::Approach;
    char airport[10] = {}, runway[6] = {};
    float length = 0, width = 0, elevation = 0;
    unsigned contacts = 0;
    Touch touch[maxContacts] = {};
    // Append-only v2 fields. Negative wind speed means a v1 record with no
    // weather / sideslip information, not a calm wind observation.
    float wind = -1, relativeWindFrom = 0, beta = 0;
};

struct Point {
    float s, d;   // ft along runway from threshold; ft right of centreline
    float h, msl; // ground clearance; altitude of the same reference above MSL (ft)
    float vs, gs, ias, pitch, t, g; // world fpm, kt, kt, nose-up deg, seconds from TD, G
    double range() const { return std::hypot(double(s), double(d)); }
};

struct Record {
    Summary info{};
    std::vector<Point> points;
};

// Fit the local surface, not the aircraft path or the whole runway. The
// signed distance increases in the landing direction, including reciprocals.
// Use original samples before display decimation or wire rounding.
inline std::optional<double> touchdownSlopePct(const Record& record) {
    const auto& r = record.info;
    if (!r.contacts || !r.runway[0]) return {};
    const auto& td = r.touch[0];
    if (!(td.along > 0 && td.along < r.length && std::abs(td.right) <= r.width/2)) return {};

    const auto& points = record.points;
    auto first = std::lower_bound(points.begin(), points.end(), -3.f,
        [](const Point& p, float t) { return p.t < t; });
    auto last = first;
    auto onStrip = [&](const Point& p) {
        return p.s > 0 && p.s <= r.length && std::abs(p.d) <= r.width/2 &&
               std::abs(p.s - td.along) <= 120;
    };
    double sx=0, sz=0, sxx=0, sxz=0, n=0, lo=0, hi=0;
    for (; last != points.end() && last->t <= 3; ++last) {
        const auto& p = *last;
        if (!onStrip(p)) continue;
        const double x = p.s - td.along, z = double(p.msl) - p.h;
        sx += x; sz += z; sxx += x*x; sxz += x*z; ++n;
        lo = std::min(lo,x); hi = std::max(hi,x);
    }
    // Require support on both sides of first contact. A partial live report
    // or sparse sample stream must not be mistaken for a level runway.
    if (n < 5 || lo > -40 || hi < 40) return {};
    const double grade = (sxz - sx*sz/n) / (sxx - sx*sx/n);
    if (!std::isfinite(grade) || std::abs(grade) > .35) return {};
    const double intercept = (sz - grade*sx)/n;
    for (auto it=first; it!=last; ++it) {
        if (!onStrip(*it)) continue;
        const double predicted = intercept + grade*(it->s - td.along);
        if (std::abs(double(it->msl) - it->h - predicted) > .3) return {};
    }
    return grade * 100;
}

struct Sample {
    double lat, lon, time;
    float h, msl, vs, gs, ias, pitch, g;
    explicit Sample(const Frame& f)
        : lat(f.lat), lon(f.lon), time(f.time),
          h(f.onGround ? 0.0 : std::max(0., f.clearance)), msl(f.alt-f.agl+h),
          vs(f.ySpeed*60), gs(f.gs), ias(f.ias), pitch(-f.pitchDown), g(f.g) {}
    Point project(const Runway& runway, double zero) const {
        Position p = runway.valid() ? runway.project(lat, lon) : Position{0, 0};
        return {float(p.along), float(p.right), h, msl, vs, gs, ias, pitch, float(time-zero), g};
    }
};

inline Point interpolate(const Point& a, const Point& b, double factor) {
    auto mix = [factor](float x, float y) { return float(x + (y-x)*factor); };
    return {mix(a.s,b.s), mix(a.d,b.d), mix(a.h,b.h), mix(a.msl,b.msl),
            mix(a.vs,b.vs), mix(a.gs,b.gs), mix(a.ias,b.ias), mix(a.pitch,b.pitch),
            mix(a.t,b.t), mix(a.g,b.g)};
}

// Keep unprojected samples until the runway is known. Walk backwards from
// touchdown, retaining only the most recent inbound pass and its own rollout.
inline Record projectTrack(Summary info, const Runway& runway, const std::deque<Sample>& trace,
                           double zero) {
    Record out{info, {}};
    if (trace.empty()) return out;
    auto& path = out.points;
    path.reserve(trace.size());
    if (!runway.valid()) {
        // Still show a flare table when scenery data isn't available. No invented runway.
        for (auto& s : trace) if (s.time >= zero-45) path.push_back(s.project(runway, zero));
        return out;
    }
    double furthest = -1;
    size_t turn = 0;
    for (auto it = trace.rbegin(); it != trace.rend(); ++it) {
        auto p = it->project(runway, zero);
        if (p.s < 0 && p.t <= 0) {
            double range = p.range();
            if (range > captureRadius) {
                if (!path.empty() && path.back().range() < captureRadius) {
                    const auto& b = path.back();
                    path.push_back(interpolate(b, p, (captureRadius-b.range())/(range-b.range())));
                }
                break;
            }
            if (range > furthest) {
                furthest = range;
                turn = path.size();
            } else if (furthest - range > .35*nm) {
                path.resize(turn+1); // base turn / earlier outward leg inside the 8 NM circle
                break;
            }
        } else if (furthest > 0 && p.s > 0) {
            break; // a previous crossing, not part of this approach
        }
        path.push_back(p);
    }
    std::reverse(path.begin(), path.end());
    for (size_t i = 1; i < path.size(); ++i) {
        auto a = path[i-1], b = path[i];
        if (a.s <= 0 && b.s >= 0 && b.s > a.s) {
            Point p = interpolate(a, b, -a.s/(b.s-a.s));
            p.s = 0;
            out.info.elevation = p.msl-p.h; // measured threshold surface, not airport ARP
            if (a.s < 0 && b.s > 0) path.insert(path.begin()+i, p);
            break;
        }
    }
    return out;
}

} // namespace threshold
