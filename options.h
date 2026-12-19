// SPDX-License-Identifier: AGPL-3.0-only
#pragma once
#include <algorithm>
#include <cctype>
#include <map>
#include <set>
#include <string>
#include <vector>

namespace options {
using std::string;

// Keep the original spelling of every argument, including quotes, backslashes
// and separators. Only inspect ASCII switch names, never re-encode file paths.
template<class S, class F> S transform(const S& text, F visit) {
    S out;
    auto space = [](auto c) { return c == ' ' || c == '\t' || c == '\r' || c == '\n'; };
    for (size_t i = 0; i < text.size();) {
        const size_t begin = i;
        if (space(text[i])) {
            while (i < text.size() && space(text[i])) ++i;
            out += text.substr(begin, i-begin);
            continue;
        }
        bool quoted = false;
        size_t slashes = 0;
        while (i < text.size() && (quoted || !space(text[i]))) {
            auto c = text[i++];
            if (c == '"' && slashes % 2 == 0) quoted = !quoted;
            slashes = c == '\\' ? slashes + 1 : 0;
        }
        out += visit(text.substr(begin, i-begin), begin);
    }
    return out;
}

template<class S> string word(const S& raw) {
    string s;
    for (auto c : raw) {
        if (static_cast<unsigned>(c) > 127) return {};
        if (c != '"') s += static_cast<char>(c);
    }
    return s;
}

inline string upper(string s) {
    for (auto& c : s) c = static_cast<char>(std::toupper(static_cast<unsigned char>(c)));
    return s;
}

inline bool starts(const string& value, const string& prefix) {
    return value.compare(0, prefix.size(), prefix) == 0;
}

inline bool operand(const string& s) {
    static const std::set<string> separate = {
        "I","D","U","FI","FU","Fo","Fe","Fd","Fp","Fa","Fi","FR","Fr",
        "Tc","Tp","AI","external:I","imsvc","sourceDependencies","ifcOutput"
    };
    return separate.count(s) != 0;
}

inline string group(string s, bool link) {
    if (link) {
        s = upper(s);
        const auto name = s.substr(0, s.find(':'));
        if (name == "DEBUG" || name == "LTCG" || name == "INCREMENTAL") return name;
        if (s == "OPT:REF" || s == "OPT:NOREF") return "REF";
        if (s == "OPT:ICF" || s == "OPT:NOICF" || starts(s,"OPT:ICF=")) return "ICF";
        return {};
    }
    if (s == "Od" || s == "Ox" || s == "O1" || s == "O2" || s == "O3") return "preset";
    if (s == "Os" || s == "Ot") return "size";
    if (s.size() == 3 && starts(s,"Ob") && s[2] >= '0' && s[2] <= '3') return "inline";
    if (starts(s,"arch:")) return "arch";
    if (s == "MT" || s == "MD" || s == "MTd" || s == "MDd") return "crt";
    if (s == "Z7" || s == "Zi" || s == "ZI") return "symbols";
    if (s == "fp:fast" || s == "fp:precise" || s == "fp:strict") return "fp";
    if (!s.empty() && s.back() == '-') s.pop_back();
    if (s == "GF" || s == "Gy" || s == "Gw" || s == "GL" || s == "GR" ||
        s == "GS" || s == "Oi" || s == "Og") return s;
    return {};
}

// Only split the independent suboptions of /OPT. Library lists, defines,
// search paths and unknown options must remain ordered and repeatable.
template<class S, class F> S switches(const S& raw, bool link, bool& pending, F visit) {
    if (pending) { pending = false; return raw; }
    const string token = word(raw);
    if (token.size() < 2 || (token[0] != '/' && token[0] != '-')) return raw;
    string s = token.substr(1);
    if (!link) pending = operand(s);
    if (link && starts(upper(s),"OPT:") && s.find(',') != string::npos) {
        S out;
        size_t start = 4;
        while (start < s.size()) {
            auto end = s.find(',', start);
            string part = token.substr(0,5) + s.substr(start,end-start);
            S kept = visit(S(part.begin(),part.end()), part.substr(1));
            if (!kept.empty()) {
                if (!out.empty()) out += ' ';
                out += kept;
            }
            if (end == string::npos) break;
            start = end+1;
        }
        return out;
    }
    return visit(raw, s);
}

struct Policy {
    std::map<string, string> selected;
    std::wstring args;

    explicit Policy(const std::wstring& input, bool link) {
        std::vector<std::wstring> parts;
        std::map<string,size_t> last;
        bool pending = false;
        transform(input, [&](const std::wstring& raw, size_t) {
            auto part = switches(raw,link,pending,[&](const std::wstring& flag, const string& s) {
                const auto key = group(s,link);
                if (key.empty()) return flag;
                if (last.count(key)) parts[last[key]].clear();
                last[key] = parts.size();
                selected[key] = link ? upper(s) : s;
                parts.push_back(flag);
                return std::wstring{};
            });
            if (!part.empty()) parts.push_back(part);
            return std::wstring{};
        });
        for (const auto& part : parts) if (!part.empty()) {
            if (!args.empty()) args += L' ';
            args += part;
        }
    }

    bool has(const string& key, const string& value) const {
        auto it = selected.find(key);
        return it != selected.end() && it->second == value;
    }
};

struct Rules {
    Policy compile, link;
    Rules(const std::wstring& c, const std::wstring& l) : compile(c,false), link(l,true) {}

    bool remove(const string& flag, bool linking) const {
        const string key = group(flag,linking);
        if (linking) {
            if (key == "INCREMENTAL" && link.has("LTCG","LTCG") && upper(flag) != "INCREMENTAL:NO")
                return true;
            return link.selected.count(key) != 0;
        }
        if (key == "symbols" && link.has("DEBUG","DEBUG:NONE")) return true;
        if (key == "preset" && flag != "Od" && compile.has("size","Os")) return true;
        return compile.selected.count(key) != 0;
    }
};
}
