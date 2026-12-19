// Test double for the actual CL and LINK executables.
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>

int wmain(int argc, wchar_t** argv) {
    for (auto key : {L"CL", L"_CL_", L"LINK", L"_LINK_"}) {
        const auto value = _wgetenv(key);
        std::wcout << key << L"=" << (value ? value : L"") << L"\n";
    }
    for (int i = 1; i < argc; ++i) {
        if (*argv[i] == L'@') {
            std::ifstream in(std::filesystem::path(argv[i]+1),std::ios::binary);
            if (!in) return 1;
            std::wcout << L"@";
            const wchar_t hex[] = L"0123456789abcdef";
            char c;
            while (in.get(c)) std::wcout << hex[(c >> 4) & 15] << hex[c & 15];
            std::wcout << L"\n";
        } else std::wcout << argv[i] << L"\n";
    }
}
