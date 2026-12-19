#pragma once

#include "contact.hpp"
#include "storage.hpp"

namespace threshold {

class Recorder {
    Frame prev{}, firstContact{};
    struct ContactPosition { double lat, lon; };
    ContactPosition contactPositions[maxContacts]{};
    std::deque<Sample> trace;
    Runway runway{};
    ContactWindow window;
    double airSince = 0, maxClearance = 0, nextSample = 0, nextSearch = 0;
    double low = 0, lowTime = 0, entryAlt = 0, bestRange = 0, turnedAt = -1;
    double lift = -1, liftHeight = 0, lastContactTime = 0;
    double rateStart = -1;
    unsigned ticks = 0;
    bool checkpoint = false, returning = false, hadFrame = false;
    unsigned announced = 0;

    void projectContact(unsigned index) {
        const auto& at = contactPositions[index];
        const auto p = runway.project(at.lat,at.lon);
        live.touch[index].along = float(p.along);
        live.touch[index].right = float(p.right);
    }
    void setRunway(const Runway& r) {
        runway = r;
        std::memcpy(live.airport, r.airport, sizeof(live.airport));
        std::memcpy(live.runway, r.name, sizeof(live.runway));
        live.length = float(r.length);
        live.width = float(r.width);
        live.elevation = float(r.elevation);
        // Facility data can arrive during rollout, after multiple contacts.
        // Keep their exact coordinates in RAM only until the attempt ends.
        if (r.valid())
            for (unsigned i=0; i<live.contacts; ++i) projectContact(i);
        ++live.revision;
    }

    void start(const Frame& f, const Runway& r) {
        live = {};
        live.id = book.nextId++;
        live.hz = book.hz;
        live.zulu = unsigned(f.zulu);
        setRunway(r);
        low = entryAlt = f.alt;
        lowTime = f.time;
        bestRange = 1e10;
        turnedAt = -1;
        returning = false;
        checkpoint = false;
        announced = 0;
    }

    void clearAttempt() {
        live = {};
        runway = Runway{};
        trace.clear();
        window = ContactWindow{};
        airSince = maxClearance = nextSearch = 0;
        lift = -1;
        returning = false;
    }

    void finish(Kind kind) {
        if (live.id) {
            live.kind = kind;
            ++live.revision;
            book.append(snapshot());
        }
        clearAttempt();
        returning = kind != Kind::Landing;
    }

    void sample(const Frame& f, bool event) {
        // Phase accumulator, not "sleep for 1/hz since the previous frame":
        // at 50 sim frames/s that naive strategy only achieves 25 instead of 30.
        const bool due = f.time + 1e-6 >= nextSample;
        if (due) {
            const double dt = 1./book.hz;
            nextSample += (1+std::floor((f.time+1e-6-nextSample)/dt))*dt;
            ++ticks;
        }
        if (rateStart < 0) rateStart = f.time;
        if (f.time-rateStart >= 2) {
            effectiveHz = std::min<double>(book.hz, ticks/(f.time-rateStart));
            ticks = 0;
            rateStart = f.time;
        }
        if ((!due && !event) || (f.onGround && !live.contacts)) return;
        if (!live.id && (f.agl > 11000 || (returning && f.ySpeed > 1))) {
            trace.clear();
            return;
        }
        trace.emplace_back(f);
        if (trace.size() > maxSamples) trace.pop_front();
        if (live.id) ++live.revision;
    }

    void approach(const Frame& f, const std::vector<Runway>& runways) {
        if (f.time >= nextSearch && f.gs >= 12 && f.ySpeed <= 1.5 && (!returning || f.ySpeed < -.8)) {
            nextSearch = f.time+.25;
            Runway match = selectRunway(runways, f, false, runway);
            if (match.valid()) {
                if (!live.id) start(f, match);
                else if (!runway.same(match)) {
                    setRunway(match);
                    bestRange = 1e10;
                }
            }
        }
        if (!live.id) return;
        Position p = runway.project(f.lat,f.lon);
        if (f.alt <= low) { low = f.alt; lowTime = f.time; }
        bestRange = std::min(bestRange, p.range());
        bool climbing = f.alt-low > (low-runway.elevation < 1000 ? 75 : 160)
                     && f.time-lowTime > 2;
        bool turning = std::abs(angle(f.track-runway.heading)) > 70 ||
                       (p.along < 0 && p.range()-bestRange > .4*nm);
        if (!turning) turnedAt = -1;
        else if (turnedAt < 0) turnedAt = f.time;
        bool away = turnedAt >= 0 && f.time-turnedAt >= 5;
        if (climbing || away || p.along > runway.length+200 || p.range() > captureRadius+500) {
            // A level overflight should not clutter the log with "missed approaches".
            if (entryAlt-low > 80 || low-runway.elevation < 400) {
                live.zulu = unsigned(f.zulu);
                finish(Kind::Missed);
            } else {
                clearAttempt();
                returning = true;
            }
            airSince = f.time;
        }
    }

    void contact(const Frame& f, const std::vector<Runway>& runways) {
        if (!live.contacts) {
            Runway match = selectRunway(runways, f, true);
            if (!live.id) start(f, match);
            else setRunway(match);
            firstContact = f;
            live.wind = float(f.windSpeed);
            live.relativeWindFrom = float(angle(f.windFrom - f.heading));
            live.beta = float(f.beta);
            live.kind = Kind::Rollout;
            live.zulu = unsigned(f.zulu);
        }
        lastContactTime = f.time;
        if (live.contacts < maxContacts) {
            const unsigned i = live.contacts++;
            contactPositions[i] = {f.lat,f.lon};
            auto& td = live.touch[i];
            td = window.begin(prev, f);
            td.elapsed = float(f.time-firstContact.time);
            if (runway.valid()) projectContact(i);
        }
        ++live.revision;
    }

    void rollout(const Frame& f, const std::vector<Runway>& runways) {
        if (!f.onGround) {
            if (lift < 0) { lift = f.time; liftHeight = 0; }
            liftHeight = std::max(liftHeight, f.clearance);
            window.observe(f);
            if (f.time-lift >= 7 || liftHeight > 45) {
                // A touch-and-go ends at liftoff. Don't draw its climb down the runway.
                while (!trace.empty() && trace.back().time >= lift) trace.pop_back();
                double departure = lift;
                finish(Kind::TouchGo);
                airSince = departure;
            }
            return;
        }
        if (lift >= 0) {
            if (f.time-lift >= .09 || liftHeight > .5) contact(f, runways);
            lift = -1;
        }
        auto& td = live.touch[live.contacts-1];
        const float oldG = td.g;
        const Source oldSource = td.source;
        window.update(f, td);
        if (oldG != td.g || oldSource != td.source) ++live.revision;
        if (!runway.valid() && f.time >= nextSearch) {
            nextSearch = f.time+.5;
            Runway match = selectRunway(runways, firstContact, true);
            if (match.valid()) setRunway(match);
        }
        double elapsed = f.time-firstContact.time;
        bool exited = false;
        if (runway.valid()) {
            auto p = runway.project(f.lat, f.lon);
            exited = p.along > runway.length+60 || std::abs(p.right) > runway.width*.5+5;
        }
        // One summary per landing, after the 1.5 s G window. An early bounce
        // delays it until ground contact is stable, not one popup per wheel.
        if (f.time-lastContactTime >= 1.5 && announced != live.id) {
            announced = live.id;
            if (book.popup) notice = live;
        }
        if (f.time-lastContactTime > 1.6 &&
            (exited || f.gs < 18 || elapsed > 210 || (!runway.valid() && elapsed > 30))) {
            finish(Kind::Landing);
        } else if (!checkpoint && elapsed > 2) {
            book.write(snapshot()); // retain TD even if the user quits during rollout
            checkpoint = true;
        }
    }

    static bool discontinuity(const Frame& f, const Frame& p) {
        double dt = f.time-p.time;
        if (dt < 0 || dt > 5 || std::abs(f.alt-p.alt) > 180+dt*600) return true;
        auto d = LocalPlane(p.lat,p.lon).offset(f.lat,f.lon);
        return std::hypot(d.east,d.north) > 320+dt*std::max(1500.,p.gs*3.);
    }

public:
    Logbook book;
    Summary live{}, notice{};
    double effectiveHz = 0;
    bool airborne() const { return hadFrame && !prev.onGround; }
    bool ready() const { return hadFrame; }
    void configure(unsigned hz, bool popup) {
        if (hz < 1 || hz > 30 || (hz == book.hz && popup == book.popup)) return;
        const bool rateChanged = hz != book.hz;
        book.configure(hz,popup);
        if (!rateChanged) return;
        nextSample = hadFrame ? prev.time+1./hz : 0;
        effectiveHz = ticks = 0;
        rateStart = -1;
        if (live.id) { live.hz = hz; ++live.revision; }
    }
    Record snapshot() const {
        double zero = live.contacts ? firstContact.time : (trace.empty() ? 0 : trace.back().time);
        return projectTrack(live, runway, trace, zero);
    }
    void reset() {
        notice = {};
        if (live.contacts) finish(Kind::Landing);
        else clearAttempt();
        hadFrame = false;
        nextSample = effectiveHz = ticks = 0;
        rateStart = -1;
    }

    void feed(const Frame& f, const std::vector<Runway>& runways) {
        if (f.slew || !location(f.lat,f.lon) || !std::isfinite(f.time) || !std::isfinite(f.alt)
            || !std::isfinite(f.agl) || !std::isfinite(f.clearance)) {
            if (hadFrame) reset();
            return;
        }
        if (hadFrame && f.time == prev.time) return;
        if (hadFrame && discontinuity(f, prev)) reset();
        const bool rising = !f.onGround && (!hadFrame || prev.onGround);
        const bool contactEdge = f.onGround && hadFrame && !prev.onGround;
        if (!live.contacts && rising) { airSince = f.time; maxClearance = 0; }
        if (!live.contacts && contactEdge) {
            if (f.gs >= 10 && f.time-airSince >= 1.5 && maxClearance > 3) contact(f, runways);
            else clearAttempt();
        }
        sample(f, live.id && (contactEdge || rising));
        if (live.contacts) rollout(f, runways);
        else if (!f.onGround) {
            maxClearance = std::max(maxClearance, f.clearance);
            window.observe(f);
            approach(f, runways);
        }
        prev = f;
        hadFrame = true;
    }
};

} // namespace threshold
