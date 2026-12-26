#pragma once

#include "record.hpp"
#include <cstddef>

namespace threshold {

// Small, versioned per-attempt files. Store only relative runway coordinates,
// not an entire flight or a list of real-world positions.
class Logbook {
    struct FileHeader {
        uint32_t magic = 0x32524854; // THR2
        uint32_t count = 0;
        Summary info{};
    };
    static constexpr uint32_t legacy = 0x31524854;
    static constexpr size_t v1Size = offsetof(FileHeader,info) + offsetof(Summary,wind);
    static_assert(v1Size == 636 && sizeof(Point) == 40, "changed on-disk layout");
    static bool readHeader(FILE* fp, FileHeader& h) {
        if (std::fread(&h, v1Size, 1, fp) != 1) return false;
        if (h.magic == legacy) return true;
        return h.magic == FileHeader{}.magic &&
            std::fread(reinterpret_cast<unsigned char*>(&h)+v1Size,sizeof(h)-v1Size,1,fp) == 1;
    }
    static constexpr uint32_t complete = 0x454e4f44;
    static constexpr const char* config = "\\work\\threshold-hz.txt";

    static bool nameOK(const char* text, size_t n) {
        for (size_t i=0; i<n; ++i) {
            char c = text[i];
            if (!c) return true;
            if (!(('0' <= c && c <= '9') || ('A' <= c && c <= 'Z') || c == '-')) return false;
        }
        return false;
    }

    static bool valid(const FileHeader& h) {
        const Summary& s = h.info;
        return h.count <= maxSamples+2 && h.count > 0 &&
               s.id > 0 && s.contacts <= maxContacts &&
               s.hz >= 1 && s.hz <= 30 && s.kind <= Kind::TouchGo &&
               nameOK(s.airport, sizeof(s.airport)) && nameOK(s.runway, sizeof(s.runway)) &&
               s.length >= 0 && s.length <= 35000 && s.width >= 0 && s.width <= 1650;
    }

    static FILE* file(unsigned slot, const char* mode) {
        char path[64];
        std::snprintf(path, sizeof(path), "\\work\\threshold-%u.dat", slot);
        return std::fopen(path, mode);
    }

    // Files from the original eight-slot ring need not be moved. Attempt IDs
    // can also have gaps, so only reuse the oldest slot once all are occupied.
    unsigned slotFor(unsigned id) const {
        if (history.size()==historySize) return history.back().slot;
        bool used[historySize] = {};
        for (const auto& entry : history) used[entry.slot] = true;
        unsigned slot = id % historySize;
        while (used[slot]) slot = (slot+1) % historySize;
        return slot;
    }

    // Index headers only. Loading a hundred complete 30 Hz tracks on every
    // flight start would keep up to 216 MB resident in the WASM module.
    static bool read(unsigned slot, Summary& info, std::vector<Point>* points = nullptr) {
        auto* fp = file(slot,"rb");
        if (!fp) return false;
        FileHeader h;
        bool ok = readHeader(fp,h) && valid(h);
        if (ok && points) {
            points->resize(h.count);
            ok = std::fread(points->data(), sizeof(Point), h.count, fp) == h.count;
        } else if (ok) {
            ok = std::fseek(fp, long(sizeof(Point)*h.count), SEEK_CUR) == 0;
        }
        uint32_t end = 0;
        ok = ok && std::fread(&end, sizeof(end), 1, fp) == 1 && end == complete;
        std::fclose(fp);
        if (ok) info = h.info;
        return ok;
    }

public:
    struct Entry {
        Summary info;
        unsigned slot;
        std::vector<Point> unsaved; // keep the report usable on a failed save
    };
    std::deque<Entry> history;
    unsigned hz = 30, nextId = 1;
    bool storeOK = true, popup = true, runwayMeters = false;

    void restore() {
        if (auto* fp = std::fopen(config, "rb")) {
            // Older settings contain just Hz or Hz and the popup flag.
            unsigned value = 0, show = 1, meters = 0;
            if (std::fscanf(fp, "%u %u %u", &value, &show, &meters) >= 1 && value >= 1 && value <= 30)
                hz = value;
            popup = show != 0;
            runwayMeters = meters == 1;
            std::fclose(fp);
        }
        for (unsigned i = 0; i < historySize; ++i) {
            Summary info;
            if (!read(i,info)) continue;
            nextId = std::max(nextId, info.id+1);
            history.push_back({info,i,{}});
        }
        std::sort(history.begin(), history.end(),
                  [](const Entry& a, const Entry& b) { return a.info.id > b.info.id; });
    }

    bool load(unsigned id, Record& out) const {
        for (const auto& e : history) if (e.info.id == id) {
            if (e.unsaved.empty()) return read(e.slot,out.info,&out.points) && out.info.id == id;
            out = {e.info,e.unsaved};
            return true;
        }
        return false;
    }

    void configure(unsigned value, bool show, bool meters) {
        if (value < 1 || value > 30) return;
        hz = value;
        popup = show;
        runwayMeters = meters;
        FILE* fp = std::fopen(config, "wb");
        if (!fp) { storeOK = false; return; }
        bool ok = std::fprintf(fp, "%u %u %u\n", hz, unsigned(popup), unsigned(runwayMeters)) > 0;
        if (std::fclose(fp) != 0 || !ok) storeOK = false;
    }

    bool write(const Record& record, unsigned slot) {
        FileHeader header;
        header.count = unsigned(record.points.size());
        header.info = record.info;
        if (header.info.kind == Kind::Rollout) header.info.kind = Kind::Landing;
        auto* fp = file(slot, "wb");
        if (!fp) { storeOK = false; return false; }
        bool ok = std::fwrite(&header, sizeof(header), 1, fp) == 1 &&
                  std::fwrite(record.points.data(), sizeof(Point), header.count, fp) == header.count &&
                  std::fwrite(&complete, sizeof(complete), 1, fp) == 1;
        if (std::fclose(fp) != 0 || !ok) { storeOK = false; return false; }
        return true;
    }

    void checkpoint(const Record& record) {
        if (record.points.empty()) return;
        const unsigned slot = slotFor(record.info.id);
        // The new touchdown is already visible as the live report. Never
        // leave a selectable entry pointing to a repurposed slot.
        if (write(record,slot) && history.size()==historySize) history.pop_back();
    }

    void append(Record record) {
        if (record.points.empty()) return;
        const unsigned slot = slotFor(record.info.id);
        const bool saved = write(record,slot);
        if (history.size()==historySize) history.pop_back();
        history.push_front({record.info,slot,{}});
        if (!saved) history.front().unsaved = std::move(record.points);
    }
};

} // namespace threshold
