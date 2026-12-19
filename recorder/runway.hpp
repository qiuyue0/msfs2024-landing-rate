#pragma once

#include "telemetry.hpp"
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <vector>

namespace threshold {

inline constexpr double feet = 1.0 / 0.3048;
inline constexpr double nm = 1852.0 * feet;
inline constexpr double rad = 3.14159265358979323846 / 180;
inline constexpr double captureRadius = 8 * nm;
inline double angle(double degrees) { return std::remainder(degrees, 360.); }
inline bool location(double lat, double lon) { return std::abs(lat) <= 90 && std::abs(lon) <= 180; }

// Project WGS84 onto the runway centre's east/north tangent plane. In contrast to
// a fixed ft/degree factor, this also works on a high-latitude, east-west final.
struct LocalPlane {
    double lat, lon, sinLat, cosLat, n;
    static constexpr double a = 6378137.0 * feet, e2 = 0.0066943799901413165;
    explicit LocalPlane(double lat = 0, double lon = 0)
        : lat(lat), lon(lon), sinLat(std::sin(lat*rad)), cosLat(std::cos(lat*rad)),
          n(a/std::sqrt(1-e2*sinLat*sinLat)) {}

    struct EN { double east, north; };
    EN offset(double y, double x) const {
        const double dl = angle(x-lon)*rad, s = std::sin(y*rad), c = std::cos(y*rad);
        const double r = a/std::sqrt(1-e2*s*s);
        return {r*c*std::sin(dl), cosLat*(1-e2)*(r*s - n*sinLat) - sinLat*(r*c*std::cos(dl) - n*cosLat)};
    }
};

struct Position {
    double along, right; // ft from the landing threshold; negative along = on approach
    double range() const { return std::hypot(along, right); }
};

struct Runway {
    char airport[10] = {}, name[6] = {};
    LocalPlane origin{};
    double heading = 0, east = 0, north = 0, offset = 0;
    double length = 0, width = 0, elevation = 0;
    bool valid() const { return length > 0; }
    Position project(double lat, double lon) const {
        auto p = origin.offset(lat, lon);
        return {p.east*east + p.north*north + offset, p.east*north - p.north*east};
    }
    bool same(const Runway& other) const {
        return !std::strcmp(airport, other.airport) && !std::strcmp(name, other.name);
    }
};

inline void addRunway(std::vector<Runway>& dest, const char* code, const RunwayData& r,
                      double primaryM, double secondaryM) {
    if (!location(r.lat, r.lon) || !std::isfinite(r.altitudeM) || !std::isfinite(r.heading)
        || !(r.lengthM > 50 && r.lengthM < 10000 && r.widthM >= 2 && r.widthM <= 500)) return;
    for (int end = 0; end < 2; ++end) {
        int number = end ? r.secondary : r.primary;
        int suffix = end ? r.secondarySuffix : r.primarySuffix;
        if (number < 1 || number > 44) continue;
        double displaced = end ? secondaryM : primaryM;
        if (!(displaced >= 0 && displaced < r.lengthM)) displaced = 0;
        Runway d;
        std::snprintf(d.airport, sizeof(d.airport), "%.8s", code);
        const char* sides[] = {"", "L", "R", "C", "W", "A", "B"};
        const char* cardinal[] = {"N","NE","E","SE","S","SW","W","NW"};
        if (number <= 36) std::snprintf(d.name, sizeof(d.name), "%02d%s", number,
                                        suffix >= 0 && suffix < 7 ? sides[suffix] : "");
        else std::snprintf(d.name, sizeof(d.name), "%s", cardinal[number-37]);
        d.origin = LocalPlane(r.lat, r.lon);
        d.heading = std::fmod(r.heading + end*180. + 360., 360.);
        d.east = std::sin(d.heading*rad);
        d.north = std::cos(d.heading*rad);
        d.elevation = r.altitudeM*feet;
        // The far end's displaced section is still usable for rollout.
        d.offset = (r.lengthM*.5 - displaced)*feet;
        d.length = (r.lengthM - displaced)*feet;
        d.width = r.widthM*feet;
        dest.push_back(d);
    }
}

// Re-evaluate at first contact: a late side-step to a parallel runway must
// reproject the whole final onto the runway actually used, not the nearest ARP.
inline Runway selectRunway(const std::vector<Runway>& runways, const Frame& f, bool contact,
                           const Runway& current = {}) {
    double best = 1e30;
    Runway chosen;
    for (const auto& r : runways) {
        double turn = std::abs(angle(f.track-r.heading));
        if (turn > (contact ? 65 : 55)) continue;
        Position p = r.project(f.lat, f.lon);
        double cross = std::abs(p.right);
        double score;
        if (contact) {
            if (p.along < -350 || p.along > r.length+150 || cross > r.width*.5+35) continue;
            score = cross + turn*3 + (p.along < -30 ? 120 : 0);
        } else {
            if (p.along > 0 || p.range() > captureRadius || cross > r.width*.6+120-.24*p.along)
                continue;
            const double above = f.alt-r.elevation;
            if (above > 6200 || above < -350 || above > 1100-.23*p.along) continue;
            score = cross + turn*std::min(85., 6.-p.along*.002)
                    + .14*std::abs(above-50+p.along*.0524);
            if (current.same(r)) score -= 130; // hysteresis for intersecting/parallel finals
        }
        if (score < best) { chosen = r; best = score; }
    }
    return chosen;
}

} // namespace threshold
