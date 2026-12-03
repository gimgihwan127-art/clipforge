{
  "targets": [
    {
      "target_name": "ofxhost",
      "sources": ["ofxhost.cpp"],
      "include_dirs": ["include"],
      "cflags_cc": ["-std=c++17", "-O2", "-fexceptions"],
      "conditions": [
        ["OS=='linux'", { "libraries": ["-ldl", "-pthread"] }],
        ["OS=='mac'", {
          "xcode_settings": {
            "CLANG_CXX_LANGUAGE_STANDARD": "c++17",
            "GCC_ENABLE_CPP_EXCEPTIONS": "YES",
            "MACOSX_DEPLOYMENT_TARGET": "11.0"
          }
        }],
        ["OS=='win'", {
          "defines": ["WIN32_LEAN_AND_MEAN", "NOMINMAX", "_CRT_SECURE_NO_WARNINGS"],
          "msvs_settings": { "VCCLCompilerTool": { "AdditionalOptions": ["/std:c++17", "/EHsc", "/utf-8"] } }
        }]
      ]
    }
  ]
}
