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

    static bool valid(const FileHeader& h, unsigned slot) {
        const Summary& s = h.info;
        return h.count <= maxSamples+2 && h.count > 0 &&
               s.id > 0 && s.id%historySize == slot && s.contacts <= maxContacts &&
               s.hz >= 1 && s.hz <= 30 && s.kind <= Kind::TouchGo &&
               nameOK(s.airport, sizeof(s.airport)) && nameOK(s.runway, sizeof(s.runway)) &&
               s.length >= 0 && s.length <= 35000 && s.width >= 0 && s.width <= 1650;
    }

    static FILE* file(unsigned index, const char* mode) {
        char path[64];
        std::snprintf(path, sizeof(path), "\\work\\threshold-%u.dat", index % historySize);
        return std::fopen(path, mode);
    }

public:
    std::deque<Record> history;
    unsigned hz = 30, nextId = 1;
    bool storeOK = true, popup = true;

    void restore() {
        if (auto* fp = std::fopen(config, "rb")) {
            unsigned value = 0, show = 1;
            if (std::fscanf(fp, "%u %u", &value, &show) >= 1 && value >= 1 && value <= 30)
                hz = value;
            popup = show != 0;
            std::fclose(fp);
        }
        for (unsigned i = 0; i < historySize; ++i) {
            auto* fp = file(i, "rb");
            if (!fp) continue;
            FileHeader h;
            if (readHeader(fp,h) && valid(h,i)) {
                Record record{h.info, {}};
                record.points.resize(h.count);
                uint32_t end = 0;
                if (std::fread(record.points.data(), sizeof(Point), h.count, fp) == h.count &&
                    std::fread(&end, sizeof(end), 1, fp) == 1 && end == complete) {
                    nextId = std::max(nextId, h.info.id+1);
                    history.push_back(std::move(record));
                }
            }
            std::fclose(fp);
        }
        std::sort(history.begin(), history.end(),
                  [](const Record& a, const Record& b) { return a.info.id > b.info.id; });
    }

    void configure(unsigned value, bool show) {
        if (value < 1 || value > 30) return;
        hz = value;
        popup = show;
        FILE* fp = std::fopen(config, "wb");
        if (!fp) { storeOK = false; return; }
        bool ok = std::fprintf(fp, "%u %u\n", hz, unsigned(popup)) > 0;
        if (std::fclose(fp) != 0 || !ok) storeOK = false;
    }

    void write(const Record& record) {
        FileHeader header;
        header.count = unsigned(record.points.size());
        header.info = record.info;
        if (header.info.kind == Kind::Rollout) header.info.kind = Kind::Landing;
        auto* fp = file(header.info.id, "wb");
        if (!fp) { storeOK = false; return; }
        bool ok = std::fwrite(&header, sizeof(header), 1, fp) == 1 &&
                  std::fwrite(record.points.data(), sizeof(Point), header.count, fp) == header.count &&
                  std::fwrite(&complete, sizeof(complete), 1, fp) == 1;
        if (std::fclose(fp) != 0 || !ok) storeOK = false;
    }

    void append(Record record) {
        if (record.points.empty()) return;
        write(record);
        history.push_front(std::move(record));
        if (history.size() > historySize) history.pop_back();
    }
};

} // namespace threshold
