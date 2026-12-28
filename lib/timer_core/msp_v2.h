// MSP v2 framing and ELRS backpack helpers.
//
// Byte-for-byte the same packets vrxc_elrs (custom_plugins/vrxc_elrs/msp.py)
// sends to an ELRS backpack, so elrs-netpack's XIAO (TCP) and Wrover
// (UART -> ESP-NOW) bridges forward them unchanged.
//
// Frame: '$' 'X' type flags func(u16 LE) size(u16 LE) payload crc8_dvb_s2
// where the CRC covers flags..payload.
#pragma once

#include <stddef.h>
#include <stdint.h>

namespace msp {

constexpr uint16_t kElrsGetBackpackVersion = 0x0010;
constexpr uint16_t kElrsSetSendUid         = 0x00B5;
constexpr uint16_t kElrsSetOsd             = 0x00B6;
// From a TX backpack when its DVR-record switch moves (payload[0] 1 = on).
constexpr uint16_t kElrsBackpackSetRecordingState = 0x0305;
// elrs-netpack's ESP-NOW bridge (v2.9+): pass on only what it hears from this
// UID (payload: 6-byte UID; empty clears). The bridge answers with the same
// function, payload 1 = filter on.
// v2.3.11+: a second payload byte says what else the bridge can do.
constexpr uint16_t kBridgeSetListen = 0x0F01;
constexpr uint8_t  kBridgeCapSync   = 0x01;   // answers kBridgeSync
// The bridge's radio answers what is sent to this UID all the time, also
// while OSD goes out under the pilots' UIDs (its second WiFi interface has the
// RD's UID): the RD's radio, its telemetry on, doesn't fill up with frames
// nobody answered and drop the switch.
constexpr uint8_t  kBridgeCapRdAnswer = 0x02;
// payload [n]: answered with the same [n] once everything sent before it has
// gone out over the radio.
constexpr uint16_t kBridgeSync      = 0x0F06;
// elrs-netpack's ESP-NOW bridge (v2.11+): watch for pilots' TX backpacks
// sending link statistics (Backpack > Telemetry = ESPNOW) for the next 20 s
// (payload [1]; [0] stops). Answered with the same function, payload [1].
// While on, the bridge sends kBridgeLinkReport per radio heard: about once a
// second, and at once when one links or unlinks.
constexpr uint16_t kBridgeLinkWatch  = 0x0F03;
// payload: UID(6) uplink LQ(1, 0 = no link) age in 0.1 s(1)
constexpr uint16_t kBridgeLinkReport = 0x0F04;
// While watching: a pilot's TX sent its VTX settings (Lua VTX Administrator;
// sent when it links). payload: UID(6), then MSP_SET_VTX_CONFIG's first two
// bytes (autoassign::vtxConfigMhz).
constexpr uint16_t kBridgeVtxReport  = 0x0F05;
// To a TX backpack, from its own UID: send the VTX settings again (the
// goggles' backpack asks this at power-up). The answer goes to the UID.
constexpr uint16_t kElrsReqVtxPkt    = 0x000B;

constexpr uint8_t kCommand  = '<';
constexpr uint8_t kResponse = '>';

// elrs-netpack's MSP parser (lib/msp/msp.h) holds at most 64 payload bytes.
constexpr size_t kMaxPayload = 64;
constexpr size_t kOverhead   = 9;   // $ X type flags func(2) size(2) crc
constexpr size_t kMaxFrame   = kMaxPayload + kOverhead;

uint8_t crc8DvbS2(uint8_t crc, uint8_t a);

// Writes one frame to out. Returns its length, or 0 if it doesn't fit
// (payload over kMaxPayload or outCap too small).
size_t encode(uint16_t function, const uint8_t* payload, size_t len,
              uint8_t* out, size_t outCap, uint8_t type = kCommand);

// The 6-byte backpack UID for a bind phrase, as ExpressLRS derives it:
// MD5 of `-DMY_BINDING_PHRASE="<phrase>"`, first 6 bytes, multicast bit
// cleared. Same as vrxc_elrs ELRSBackpack.hash_phrase().
void bindPhraseUid(const char* phrase, uint8_t uid[6]);

// Incremental MSP v2 parser, for the replies a backpack bridge sends back.
class Parser {
public:
    // Feed one byte. Returns true when a complete, CRC-valid frame ends.
    bool feed(uint8_t b);
    uint8_t type() const { return type_; }
    uint16_t function() const { return function_; }
    const uint8_t* payload() const { return payload_; }
    uint16_t size() const { return size_; }

private:
    enum State : uint8_t { Idle, Dollar, X, Header, Payload, Crc } st_ = Idle;
    uint8_t hdr_[5] = {};
    uint8_t hdrPos_ = 0;
    uint8_t type_ = 0;
    uint8_t crc_ = 0;
    uint16_t function_ = 0;
    uint16_t size_ = 0;
    uint16_t pos_ = 0;
    uint8_t payload_[kMaxPayload] = {};
};

}  // namespace msp
