// Minimal JSON reader/writer for Waverunner's activities, patches and presets. No dependencies.
// Not a general-purpose library: it reads well-formed JSON and reports the first error.
#pragma once

#include <map>
#include <memory>
#include <string>
#include <vector>

namespace wr {

class Json {
public:
    enum class Type { Null, Bool, Number, String, Array, Object };

    Json() = default;
    Json(std::nullptr_t) {}
    Json(bool b) : type_(Type::Bool), b_(b) {}
    Json(double n) : type_(Type::Number), n_(n) {}
    Json(int n) : type_(Type::Number), n_(n) {}
    Json(const char* s) : type_(Type::String), s_(s) {}
    Json(std::string s) : type_(Type::String), s_(std::move(s)) {}
    static Json array() { Json j; j.type_ = Type::Array; return j; }
    static Json object() { Json j; j.type_ = Type::Object; return j; }

    // Throws std::runtime_error on malformed input.
    static Json parse(const std::string& text);
    std::string dump() const;

    Type type() const { return type_; }
    bool isNull() const { return type_ == Type::Null; }
    bool isBool() const { return type_ == Type::Bool; }
    bool isNumber() const { return type_ == Type::Number; }
    bool isString() const { return type_ == Type::String; }
    bool isArray() const { return type_ == Type::Array; }
    bool isObject() const { return type_ == Type::Object; }

    bool asBool(bool def = false) const { return isBool() ? b_ : def; }
    double asNumber(double def = 0) const { return isNumber() ? n_ : def; }
    const std::string& asString() const { static const std::string empty; return isString() ? s_ : empty; }

    // Arrays
    size_t size() const { return isArray() ? a_.size() : isObject() ? o_.size() : 0; }
    const Json& operator[](size_t i) const { return i < a_.size() ? a_[i] : null(); }
    void push(Json v) { if (type_ == Type::Null) type_ = Type::Array; a_.push_back(std::move(v)); }
    const std::vector<Json>& items() const { return a_; }

    // Objects (missing keys read as null)
    bool has(const std::string& k) const { return o_.count(k) > 0; }
    const Json& operator[](const std::string& k) const { auto it = o_.find(k); return it == o_.end() ? null() : it->second; }
    const Json& operator[](const char* k) const { return (*this)[std::string(k)]; }
    void set(const std::string& k, Json v) { if (type_ == Type::Null) type_ = Type::Object; o_[k] = std::move(v); }
    const std::map<std::string, Json>& members() const { return o_; }

    std::vector<double> numbers() const {   // an array of numbers
        std::vector<double> out;
        out.reserve(a_.size());
        for (const auto& v : a_) out.push_back(v.asNumber());
        return out;
    }

private:
    static const Json& null() { static const Json n; return n; }
    void dumpTo(std::string& out) const;

    Type type_ = Type::Null;
    bool b_ = false;
    double n_ = 0;
    std::string s_;
    std::vector<Json> a_;
    std::map<std::string, Json> o_;
};

}  // namespace wr
