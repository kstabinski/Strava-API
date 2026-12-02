#include "core/Params.h"
#include "core/Dsp.h"

#include <cmath>
#include <cstring>

namespace sd {

namespace {
constexpr Curve L = Curve::Lin, G = Curve::Log, I = Curve::Int, E = Curve::Enum;

const ParamDef kParams[NumParams] = {
  {"tune", "Tune", "out", -24, 24, 0, L, "st", nullptr},
  {"level", "Level", "out", -48, 6, 0, L, "dB", nullptr},
  {"pan", "Pan", "out", -1, 1, 0, L, "", nullptr},
  {"choke", "Choke", "out", 0, 4, 0, E, "", "None|1|2|3|4"},
  {"out", "Output", "out", 0, 16, 0, E, "", "Main|1|2|3|4|5|6|7|8|9|10|11|12|13|14|15|16"},
  {"poly", "Voices", "out", 1, 4, 2, I, "", nullptr},
  {"variation", "Variation", "out", 0, 1, 0.15f, L, "%", nullptr},
  {"vel_amp", "Vel > Level", "out", 0, 1, 0.7f, L, "%", nullptr},
  {"vel_tone", "Vel > Tone", "out", 0, 1, 0.5f, L, "%", nullptr},

  {"clk_wave", "Wave", "exciter", 0, 4, 0, E, "", "Pulse|Sine|Triangle|Saw|Square"},
  {"clk_level", "Level", "exciter", 0, 1, 1, L, "%", nullptr},
  {"clk_freq", "Freq", "exciter", 20, 8000, 1800, G, "Hz", nullptr},
  {"clk_pitch", "Pitch env", "exciter", 0, 48, 0, L, "st", nullptr},
  {"clk_ptime", "Pitch time", "exciter", 2, 1000, 60, G, "ms", nullptr},
  {"clk_fm", "FM", "exciter", 0, 1, 0, L, "%", nullptr},
  {"env_delay", "Delay", "exciter", 0, 200, 0, L, "ms", nullptr},
  {"env_attack", "Attack", "exciter", 0, 200, 0, L, "ms", nullptr},
  {"env_hold", "Hold", "exciter", 0, 500, 0, L, "ms", nullptr},
  {"env_decay", "Decay", "exciter", 1, 3000, 12, G, "ms", nullptr},
  {"env_sustain", "Sustain", "exciter", 0, 1, 0, L, "%", nullptr},
  {"env_release", "Release", "exciter", 1, 5000, 40, G, "ms", nullptr},
  {"nz_type", "Noise", "exciter", 0, 5, 0, E, "", "White|Pink|Brown|Crackle|Glitch|Sample"},
  {"nz_level", "Level", "exciter", 0, 1, 0.15f, L, "%", nullptr},
  {"nz_attack", "Attack", "exciter", 0, 100, 0, L, "ms", nullptr},
  {"nz_decay", "Decay", "exciter", 1, 3000, 25, G, "ms", nullptr},
  {"nz_tone", "Tone", "exciter", 100, 20000, 9000, G, "Hz", nullptr},
  {"nz_hp", "Low cut", "exciter", 20, 5000, 200, G, "Hz", nullptr},
  {"nz_rate", "Rate", "exciter", 1, 2000, 60, G, "Hz", nullptr},
  {"nz_start", "Start", "exciter", 0, 1, 0, L, "%", nullptr},

  {"res_mode", "Model", "resonator", 0, 2, 0, E, "", "Membrane|Peaks|Off"},
  {"res_pitch", "Pitch", "resonator", 20, 1000, 52, G, "Hz", nullptr},
  {"res_decay", "Decay", "resonator", 20, 4000, 420, G, "ms", nullptr},
  {"res_damp", "Damping", "resonator", 0, 1, 0.55f, L, "%", nullptr},
  {"res_strike", "Strike", "resonator", 0, 1, 0.2f, L, "%", nullptr},
  {"res_modes", "Modes", "resonator", 1, 12, 8, I, "", nullptr},
  {"res_tension", "Tension", "resonator", 0, 1, 0.3f, L, "%", nullptr},
  {"res_sweep", "Sweep", "resonator", 0, 48, 12, L, "st", nullptr},
  {"res_stime", "Sweep time", "resonator", 5, 1000, 70, G, "ms", nullptr},
  {"res_dry", "Dry", "resonator", 0, 1, 0.25f, L, "%", nullptr},
  {"res_level", "Level", "resonator", -24, 12, 0, L, "dB", nullptr},
  {"pk1_freq", "Peak 1", "resonator", 20, 16000, 55, G, "Hz", nullptr},
  {"pk1_gain", "Gain 1", "resonator", -36, 24, 6, L, "dB", nullptr},
  {"pk1_decay", "Decay 1", "resonator", 5, 4000, 450, G, "ms", nullptr},
  {"pk2_freq", "Peak 2", "resonator", 20, 16000, 96, G, "Hz", nullptr},
  {"pk2_gain", "Gain 2", "resonator", -36, 24, -6, L, "dB", nullptr},
  {"pk2_decay", "Decay 2", "resonator", 5, 4000, 180, G, "ms", nullptr},
  {"pk3_freq", "Peak 3", "resonator", 20, 16000, 180, G, "Hz", nullptr},
  {"pk3_gain", "Gain 3", "resonator", -36, 24, -12, L, "dB", nullptr},
  {"pk3_decay", "Decay 3", "resonator", 5, 4000, 80, G, "ms", nullptr},
  {"pk4_freq", "Peak 4", "resonator", 20, 16000, 420, G, "Hz", nullptr},
  {"pk4_gain", "Gain 4", "resonator", -36, 24, -36, L, "dB", nullptr},
  {"pk4_decay", "Decay 4", "resonator", 5, 4000, 40, G, "ms", nullptr},
  {"pk5_freq", "Peak 5", "resonator", 20, 16000, 1400, G, "Hz", nullptr},
  {"pk5_gain", "Gain 5", "resonator", -36, 24, -36, L, "dB", nullptr},
  {"pk5_decay", "Decay 5", "resonator", 5, 4000, 20, G, "ms", nullptr},
  {"pk6_freq", "Peak 6", "resonator", 20, 16000, 4200, G, "Hz", nullptr},
  {"pk6_gain", "Gain 6", "resonator", -36, 24, -36, L, "dB", nullptr},
  {"pk6_decay", "Decay 6", "resonator", 5, 4000, 10, G, "ms", nullptr},

  {"eq_hp", "Low cut", "eq", 20, 2000, 20, G, "Hz", nullptr},
  {"eq_ls_freq", "Low freq", "eq", 30, 600, 90, G, "Hz", nullptr},
  {"eq_ls_gain", "Low", "eq", -18, 18, 0, L, "dB", nullptr},
  {"eq_pk_freq", "Mid freq", "eq", 40, 12000, 400, G, "Hz", nullptr},
  {"eq_pk_gain", "Mid", "eq", -18, 18, 0, L, "dB", nullptr},
  {"eq_pk_q", "Mid Q", "eq", 0.3f, 8, 1, G, "", nullptr},
  {"eq_hs_freq", "High freq", "eq", 1000, 16000, 6000, G, "Hz", nullptr},
  {"eq_hs_gain", "High", "eq", -18, 18, 0, L, "dB", nullptr},
  {"eq_lp", "High cut", "eq", 500, 20000, 20000, G, "Hz", nullptr},

#define SD_SLOT(n) \
  {"fx" #n "_kind", "Effect " #n, "fx", 0, 5, 0, E, "", "Off|Saturate|Punch|Glue|Drive|Room"}, \
  {"fx" #n "_a", "A", "fx", 0, 1, 0, L, "", nullptr}, {"fx" #n "_b", "B", "fx", 0, 1, 0, L, "", nullptr}, \
  {"fx" #n "_c", "C", "fx", 0, 1, 0, L, "", nullptr}, {"fx" #n "_d", "D", "fx", 0, 1, 0, L, "", nullptr}, \
  {"fx" #n "_e", "E", "fx", 0, 1, 0, L, "", nullptr}, {"fx" #n "_f", "F", "fx", 0, 1, 0, L, "", nullptr},
  SD_SLOT(1) SD_SLOT(2) SD_SLOT(3) SD_SLOT(4)
#undef SD_SLOT
};

const FxKindDef kFx[FxNumKinds] = {
  {"off", "Off", 0, {}},
  {"saturate", "Saturate", 5, {
    {"Drive", 0, 36, 6, L, "dB"}, {"Shape", 0, 1, 0.2f, L, "%"}, {"Color", 0, 1, 0.3f, L, "%"},
    {"Output", -24, 6, -3, L, "dB"}, {"Mix", 0, 1, 1, L, "%"}, {}}},
  {"punch", "Punch", 6, {
    {"Crunch", 0, 1, 0.2f, L, "%"}, {"Boom", 0, 1, 0.3f, L, "%"}, {"Boom freq", 30, 160, 55, G, "Hz"},
    {"Boom decay", 50, 1500, 350, G, "ms"}, {"Transients", -1, 1, 0.2f, L, ""}, {"Mix", 0, 1, 1, L, "%"}}},
  {"glue", "Glue", 6, {
    {"Threshold", -40, 0, -14, L, "dB"}, {"Ratio", 1.5f, 10, 3, G, ":1"}, {"Attack", 0.1f, 30, 3, G, "ms"},
    {"Release", 30, 1200, 150, G, "ms"}, {"Makeup", 0, 24, 3, L, "dB"}, {"Mix", 0, 1, 1, L, "%"}}},
  {"drive", "Drive", 6, {
    {"Drive", 0, 1, 0.4f, L, "%"}, {"Tone", 500, 14000, 4500, G, "Hz"}, {"Body", 20, 800, 60, G, "Hz"},
    {"Dynamics", 0, 1, 0.3f, L, "%"}, {"Output", -24, 6, -4, L, "dB"}, {"Mix", 0, 1, 1, L, "%"}}},
  {"room", "Room", 6, {
    {"Size", 0, 1, 0.35f, L, "%"}, {"Decay", 0.1f, 6, 0.7f, G, "s"}, {"Damping", 1000, 16000, 5000, G, "Hz"},
    {"Predelay", 0, 100, 8, L, "ms"}, {"Width", 0, 1, 0.8f, L, "%"}, {"Mix", 0, 1, 0.18f, L, "%"}}},
};

const char* const kGenNames[] = {"Empty", "Kick", "Tom", "808", "Snare", "Clap", "Hat", "Cymbal", "Perc", "Impact"};

void jsonString(std::string& o, const char* s) {
  o += '"';
  for (const char* p = s; p && *p; ++p) {
    if (*p == '"' || *p == '\\') o += '\\';
    o += *p;
  }
  o += '"';
}
void jsonNum(std::string& o, float v) {
  char b[32];
  // Plain formatting without printf (WebAssembly builds without stdio): up to 6 decimals.
  double x = v;
  if (x < 0) { o += '-'; x = -x; }
  long long ip = (long long)x;
  double frac = x - (double)ip;
  long long fp = (long long)std::llround(frac * 1e6);
  if (fp >= 1000000) { ip += 1; fp -= 1000000; }
  int n = 0;
  if (ip == 0) b[n++] = '0';
  char rev[24]; int r = 0;
  while (ip > 0) { rev[r++] = char('0' + ip % 10); ip /= 10; }
  while (r) b[n++] = rev[--r];
  if (fp) {
    b[n++] = '.';
    char d[6];
    for (int i = 5; i >= 0; --i) { d[i] = char('0' + fp % 10); fp /= 10; }
    int last = 5; while (last > 0 && d[last] == '0') --last;
    for (int i = 0; i <= last; ++i) b[n++] = d[i];
  }
  o.append(b, n);
}
const char* curveName(Curve c) {
  switch (c) { case Curve::Log: return "log"; case Curve::Int: return "int"; case Curve::Enum: return "enum"; default: return "lin"; }
}
}  // namespace

const char* genName(Gen g) { return kGenNames[(int)g]; }
// Impact is the Kick's engine with its own starting point (ui/kits.js).
bool genAvailable(Gen g) { return g == Gen::Empty || g == Gen::Kick || g == Gen::Impact; }

const ParamDef& paramDef(int i) { return kParams[i]; }
int paramIndex(const char* id) {
  for (int i = 0; i < NumParams; ++i)
    if (std::strcmp(kParams[i].id, id) == 0) return i;
  return -1;
}
float denorm(Curve c, float min, float max, float n) {
  n = clampf01(n);
  switch (c) {
    case Curve::Log: return min * std::pow(max / min, n);
    case Curve::Int: case Curve::Enum: return std::round(min + (max - min) * n);
    default: return min + (max - min) * n;
  }
}
float norm(Curve c, float min, float max, float v) {
  if (max == min) return 0;
  if (c == Curve::Log) return clampf01(std::log(v / min) / std::log(max / min));
  return clampf01((v - min) / (max - min));
}
const FxKindDef& fxKind(int kind) { return kFx[(kind < 0 || kind >= FxNumKinds) ? 0 : kind]; }
float fxValue(int kind, int knob, float n) {
  const FxKnob& k = fxKind(kind).k[knob];
  return denorm(k.curve, k.min, k.max, n);
}

std::string paramTableJson() {
  std::string o = "{\"params\":[";
  for (int i = 0; i < NumParams; ++i) {
    const ParamDef& d = kParams[i];
    if (i) o += ',';
    o += "{\"id\":"; jsonString(o, d.id);
    o += ",\"name\":"; jsonString(o, d.name);
    o += ",\"lane\":"; jsonString(o, d.lane);
    o += ",\"min\":"; jsonNum(o, d.min);
    o += ",\"max\":"; jsonNum(o, d.max);
    o += ",\"def\":"; jsonNum(o, d.def);
    o += ",\"curve\":"; jsonString(o, curveName(d.curve));
    o += ",\"unit\":"; jsonString(o, d.unit);
    if (d.options) { o += ",\"options\":"; jsonString(o, d.options); }
    o += '}';
  }
  o += "],\"fx\":[";
  for (int k = 0; k < FxNumKinds; ++k) {
    const FxKindDef& f = kFx[k];
    if (k) o += ',';
    o += "{\"id\":"; jsonString(o, f.id);
    o += ",\"name\":"; jsonString(o, f.name);
    o += ",\"knobs\":[";
    for (int j = 0; j < f.knobs; ++j) {
      const FxKnob& n = f.k[j];
      if (j) o += ',';
      o += "{\"name\":"; jsonString(o, n.name);
      o += ",\"min\":"; jsonNum(o, n.min);
      o += ",\"max\":"; jsonNum(o, n.max);
      o += ",\"def\":"; jsonNum(o, n.def);
      o += ",\"curve\":"; jsonString(o, curveName(n.curve));
      o += ",\"unit\":"; jsonString(o, n.unit);
      o += '}';
    }
    o += "]}";
  }
  o += "],\"gens\":[";
  for (int g = 0; g < (int)Gen::Count; ++g) {
    if (g) o += ',';
    o += "{\"name\":"; jsonString(o, kGenNames[g]);
    o += genAvailable((Gen)g) ? ",\"ready\":true}" : ",\"ready\":false}";
  }
  o += "],\"drawers\":16,\"firstNote\":36}";
  return o;
}

}  // namespace sd
