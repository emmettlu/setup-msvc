// SPDX-License-Identifier: AGPL-3.0-only
#include <windows.h>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>
#include <type_traits>
#include "options.h"

namespace fs = std::filesystem;
using std::wstring;

std::string read(const fs::path& file) {
    std::ifstream in(file, std::ios::binary);
    if (!in) throw std::runtime_error("Cannot read " + file.string());
    return std::string(std::istreambuf_iterator<char>(in), {});
}

wstring env(const wchar_t* key) {
    auto value = _wgetenv(key);
    return value ? value : L"";
}

void set(const wchar_t* key, const wstring& value) {
    if (!SetEnvironmentVariableW(key, value.empty() ? nullptr : value.c_str()) && !value.empty())
        throw std::runtime_error("Cannot update compiler environment");
}

// Keep the original encoding and never edit a build system's response file.
struct Driver {
    options::Rules rules{env(L"MSVC_COMPILE_PARA"),env(L"MSVC_LINK_PARA")};
    bool clang = false;

    template<class S> S clean(const S& text, bool linker, bool response = false) {
        bool pending = false, linking = linker;
        return options::transform(text, [&](const S& raw, size_t pos) -> S {
            if (response && pos && !linker && linking) {
                // In a CL command file, /link consumes the rest of its line.
                for (auto i = pos; i && (text[i-1] == ' ' || text[i-1] == '\t' ||
                     text[i-1] == '\r' || text[i-1] == '\n'); --i)
                    if (text[i-1] == '\n' || text[i-1] == '\r') linking = false;
            }
            if constexpr (std::is_same_v<S,wstring>) {
                if (!pending && !response && (raw[0] == '@' || raw.rfind(L"\"@",0) == 0)) {
                    auto name = raw.substr(raw.find(L'@')+1);
                    name.erase(std::remove(name.begin(),name.end(),L'"'),name.end());
                    if (!name.empty() && fs::is_regular_file(name)) {
                        auto path = rewrite(name,linking);
                        return path == name ? raw : L"@\"" + path + L"\"";
                    }
                }
            }
            return options::switches(raw,linking,pending,[&](const S& flag, const std::string& s) -> S {
                if (clang) {
                    if (rules.compile.has("size","Os") && (s == "O1" || s == "O2" || s == "O3")) {
                        auto value = flag;
                        value[value.find('O')+1] = 's';
                        return value;
                    }
                    return flag;
                }
                if (s == "link") linking = true;
                return rules.remove(s,linking) ? S{} : flag;
            });
        });
    }

    void cleanEnv(const wchar_t* key, bool linking, const wstring& extra = {}) {
        auto before = env(key);
        auto after = clean(before,linking);
        if (!extra.empty()) {
            if (!after.empty()) after += L' ';
            after += extra;
        }
        if (before != after) set(key,after);
    }

    std::vector<fs::path> files;
    ~Driver() {
        for (const auto& file : files) DeleteFileW(file.c_str());
    }
    wstring rewrite(const wstring& name, bool linking) {
        auto bytes = read(name);
        auto original = bytes;
        if (bytes.compare(0, 2, "\xff\xfe") == 0) {
            wstring wide((bytes.size()-2)/2, L'\0');
            memcpy(wide.data(), bytes.data()+2, wide.size()*2);
            wide = clean(wide,linking,true);
            bytes.resize(2 + wide.size()*2);
            memcpy(bytes.data()+2, wide.data(), wide.size()*2);
        } else {
            const bool bom = bytes.compare(0, 3, "\xef\xbb\xbf") == 0;
            bytes = bom ? bytes.substr(0,3) + clean(bytes.substr(3),linking,true) : clean(bytes,linking,true);
        }
        if (original == bytes) return name;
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
    Driver driver;
    const bool linker = _wcsicmp(exe.stem().c_str(), L"link") == 0;
    driver.clang = exe.stem().wstring().find(L"clang") == 0;
    const auto first = args.find_first_not_of(L" \t");
    const auto mode = first == wstring::npos ? L"" : args.substr(first,args.find_first_of(L" \t",first)-first);
    // link.exe /lib and /dump run different tools with unrelated option sets.
    const bool utility = linker && (!_wcsicmp(mode.c_str(), L"/lib") || !_wcsicmp(mode.c_str(), L"-lib") ||
                                    !_wcsicmp(mode.c_str(), L"/dump") || !_wcsicmp(mode.c_str(), L"-dump"));
    if (!utility) {
        args = driver.clean(args,linker);
        if (!driver.clang) {
            driver.cleanEnv(L"LINK",true);
            // CL may invoke the real linker internally, bypassing PATH.
            driver.cleanEnv(L"_LINK_",true,linker ? L"" : driver.rules.link.args);
            if (linker) {
                args += L" " + driver.rules.link.args;
            } else {
                driver.cleanEnv(L"CL",false);
                driver.cleanEnv(L"_CL_",false);
                // Keep compiler options before any /link, even inside an @file.
                args = driver.rules.compile.args + L" " + args;
                // A nested link proxy already inherits the cleaned _LINK_.
                set(L"MSVC_LINK_PARA",L"");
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
