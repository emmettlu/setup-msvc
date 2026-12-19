// SPDX-License-Identifier: AGPL-3.0-only
#include <windows.h>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>
#include <cwctype>

namespace fs = std::filesystem;
using std::wstring;

template<class Char>
bool filter(std::basic_string<Char>& text) {
    bool changed = false;
    auto boundary = [](Char c) { return c == '"' || c == ' ' || c == '\t' || c == '\r' || c == '\n'; };
    for (size_t i = 0; i + 2 < text.size(); ++i) {
        if ((i == 0 || boundary(text[i-1])) && (text[i] == '/' || text[i] == '-') &&
            text[i+1] == 'O' && text[i+2] >= '1' && text[i+2] <= '3' &&
            (i + 3 == text.size() || boundary(text[i+3]))) {
            text[i+2] = 's';
            changed = true;
        }
    }
    return changed;
}

std::string read(const fs::path& file) {
    std::ifstream in(file, std::ios::binary);
    if (!in) throw std::runtime_error("Cannot read " + file.string());
    return std::string(std::istreambuf_iterator<char>(in), {});
}

// Keep the original encoding and never edit a build system's response file.
struct Responses {
    std::vector<fs::path> files;
    ~Responses() {
        for (const auto& file : files) DeleteFileW(file.c_str());
    }
    wstring rewrite(const wstring& name) {
        auto bytes = read(name);
        bool changed;
        if (bytes.compare(0, 2, "\xff\xfe") == 0) {
            wstring wide((bytes.size()-2)/2, L'\0');
            memcpy(wide.data(), bytes.data()+2, wide.size()*2);
            changed = filter(wide);
            memcpy(bytes.data()+2, wide.data(), wide.size()*2);
        } else {
            const bool bom = bytes.compare(0, 3, "\xef\xbb\xbf") == 0;
            if (bom) bytes[2] = ' ';
            changed = filter(bytes);
            if (bom) bytes[2] = '\xbf';
        }
        if (!changed) return name;
        wchar_t tmp[MAX_PATH];
        if (!GetTempFileNameW(fs::temp_directory_path().c_str(), L"rsp", 0, tmp))
            throw std::runtime_error("Cannot create response file");
        files.emplace_back(tmp);
        std::ofstream out(files.back(), std::ios::binary);
        out.write(bytes.data(), bytes.size());
        out.close();
        if (!out) throw std::runtime_error("Cannot write response file");
        return tmp;
    }
};

int wmain() try {
    wchar_t self[32768];
    if (!GetModuleFileNameW(nullptr, self, 32768)) return 1;
    const fs::path exe(self);
    const wstring real = fs::u8path(read(wstring(self) + L".target")).wstring();
    wstring args = GetCommandLineW();
    const size_t end = args[0] == '"' ? args.find('"', 1) : args.find_first_of(L" \t");
    args = end == wstring::npos ? L"" : args.substr(end + (args[0] == '"'));
    Responses rsp;
    if (_wcsicmp(exe.stem().c_str(), L"link") != 0) {
        filter(args);
        for (const auto key : {L"CL", L"_CL_"}) {
            if (const auto value = _wgetenv(key)) {
                wstring flags(value);
                if (filter(flags)) SetEnvironmentVariableW(key, flags.c_str());
            }
        }
        bool quoted = false;
        for (size_t i = 0; i < args.size(); ++i) {
            // Accept both @"path with spaces" and "@path with spaces".
            const bool whole = args[i] == '"' && i+1 < args.size() && args[i+1] == '@';
            if (quoted || (!whole && args[i] != '@') || (i && !iswspace(args[i-1]))) {
                if (args[i] == '"' && (!i || args[i-1] != '\\')) quoted = !quoted;
                continue;
            }
            size_t j = i + (whole ? 2 : 1);
            bool inQuote = whole;
            wstring name;
            for (; j < args.size() && (inQuote || !iswspace(args[j])); ++j) {
                if (args[j] == '"') inQuote = !inQuote;
                else name += args[j];
            }
            if (!name.empty() && fs::is_regular_file(name)) {
                const auto replacement = L"@\"" + rsp.rewrite(name) + L"\"";
                args.replace(i, j-i, replacement);
                i += replacement.size()-1;
            } else {
                i = j-1;
            }
        }
        // One marker per driver, even when thousands of files are compiled.
        const auto marker = wstring(self) + L".used";
        if (GetFileAttributesW(marker.c_str()) == INVALID_FILE_ATTRIBUTES)
            std::ofstream(fs::path(marker)) << "active";
    }
    wstring cmd = L"\"" + real + L"\" " + args;
    STARTUPINFOW si{};
    si.cb = sizeof(si);
    PROCESS_INFORMATION pi{};
    if (!CreateProcessW(real.c_str(), cmd.data(), nullptr, nullptr, TRUE, 0, nullptr, nullptr, &si, &pi))
        throw std::runtime_error("Cannot run compiler");
    CloseHandle(pi.hThread);
    DWORD code = 1;
    WaitForSingleObject(pi.hProcess, INFINITE);
    GetExitCodeProcess(pi.hProcess, &code);
    CloseHandle(pi.hProcess);
    return static_cast<int>(code);
} catch (const std::exception& e) {
    std::cerr << e.what() << '\n';
    return 1;
}
