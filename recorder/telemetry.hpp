#pragma once

#include <cstdint>

namespace threshold {

// SimConnect sends each column in definition order, not by name. Keep the native
// SDK probe and the standalone module on exactly the same wire layout.
#define THRESHOLD_COLUMNS(X) \
    X(time,      "SIMULATION TIME",                 "seconds") \
    X(zulu,      "ZULU TIME",                       "seconds") \
    X(lat,       "PLANE LATITUDE",                  "degrees") \
    X(lon,       "PLANE LONGITUDE",                 "degrees") \
    X(track,     "GPS GROUND TRUE TRACK",           "degrees") \
    X(alt,       "PLANE ALTITUDE",                  "feet") \
    X(clearance, "PLANE ALT ABOVE GROUND MINUS CG", "feet") \
    X(agl,       "PLANE ALT ABOVE GROUND",          "feet") \
    X(ySpeed,    "VELOCITY WORLD Y",                "feet per second") \
    X(gs,        "GROUND VELOCITY",                 "knots") \
    X(ias,       "AIRSPEED INDICATED",              "knots") \
    X(pitchDown, "PLANE PITCH DEGREES",             "degrees") \
    X(bank,      "PLANE BANK DEGREES",              "degrees") \
    X(g,         "G FORCE",                         "gforce") \
    X(onGround,  "SIM ON GROUND",                   "bool") \
    X(onRunway,  "ON ANY RUNWAY",                   "bool") \
    X(slew,      "IS SLEW ACTIVE",                  "bool") \
    X(normal,    "PLANE TOUCHDOWN NORMAL VELOCITY", "feet per second") \
    X(tdLat,     "PLANE TOUCHDOWN LATITUDE",        "degrees") \
    X(tdLon,     "PLANE TOUCHDOWN LONGITUDE",       "degrees") \
    X(windSpeed, "AMBIENT WIND VELOCITY",           "knots") \
    X(windFrom,  "AMBIENT WIND DIRECTION",          "degrees") \
    X(heading,   "PLANE HEADING DEGREES TRUE",      "degrees") \
    X(beta,      "INCIDENCE BETA",                  "degrees")

struct Column { const char* name; const char* unit; };
#define FIELD(key, name, unit) double key = 0;
struct Frame { THRESHOLD_COLUMNS(FIELD) };
#undef FIELD
#define COLUMN(key, name, unit) {name, unit},
inline constexpr Column columns[] = { THRESHOLD_COLUMNS(COLUMN) };
#undef COLUMN
#undef THRESHOLD_COLUMNS
inline constexpr unsigned columnCount = sizeof(columns) / sizeof(columns[0]);
static_assert(sizeof(Frame) == columnCount * sizeof(double));

inline constexpr const char* facilityFields[] = {
    "OPEN AIRPORT", "N_RUNWAYS",
    "OPEN RUNWAY", "LATITUDE", "LONGITUDE", "ALTITUDE", "HEADING", "LENGTH", "WIDTH",
    "PRIMARY_NUMBER", "PRIMARY_DESIGNATOR", "SECONDARY_NUMBER", "SECONDARY_DESIGNATOR",
    "OPEN PRIMARY_THRESHOLD", "LENGTH", "ENABLE", "CLOSE PRIMARY_THRESHOLD",
    "OPEN SECONDARY_THRESHOLD", "LENGTH", "ENABLE", "CLOSE SECONDARY_THRESHOLD",
    "CLOSE RUNWAY", "CLOSE AIRPORT"
};

#pragma pack(push, 1)
struct RunwayData {
    double lat, lon, altitudeM;
    float heading, lengthM, widthM;
    int32_t primary, primarySuffix, secondary, secondarySuffix;
};
struct Pavement { float lengthM; int32_t enabled; };
#pragma pack(pop)
static_assert(sizeof(RunwayData) == 52 && sizeof(Pavement) == 8);

} // namespace threshold
