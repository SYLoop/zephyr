use std::path::PathBuf;
use std::process::Command;

fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        enclave();
    }
    tauri_build::build()
}

fn run(program: &str, args: &[&str]) -> String {
    let out = Command::new(program)
        .args(args)
        .output()
        .unwrap_or_else(|e| panic!("{program}: {e}"));
    let said = String::from_utf8_lossy(&out.stderr);
    assert!(out.status.success(), "{program} {args:?}: {said}");
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

/// Compiles macos/enclave.swift (the Secure Enclave key, which only CryptoKit offers without an
/// entitlement), macos/mic.swift (the microphone) and macos/face.swift (the camera) into a static library for the target's architecture, and links it.
fn enclave() {
    println!("cargo:rerun-if-changed=macos/enclave.swift");
    println!("cargo:rerun-if-changed=macos/mic.swift");
    println!("cargo:rerun-if-changed=macos/face.swift");
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let arch = match std::env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "aarch64" => "arm64",
        _ => "x86_64",
    };
    let sdk = run("xcrun", &["--sdk", "macosx", "--show-sdk-path"]);
    let swiftc = run("xcrun", &["--find", "swiftc"]);
    let target = format!("{arch}-apple-macos13.0");
    let library = out.join("libzephyr_enclave.a");
    let library = library.to_str().unwrap();
    let args = [
        "-parse-as-library",
        "-emit-library",
        "-static",
        "-O",
        "-module-name",
        "ZephyrEnclave",
        "-target",
        &target,
        "-sdk",
        &sdk,
        "-o",
        library,
        "macos/enclave.swift",
        "macos/mic.swift",
        "macos/face.swift",
    ];
    run(&swiftc, &args);
    // The Swift runtime is macOS's own; the toolchain's folder has its compatibility shims.
    let toolchain = PathBuf::from(&swiftc);
    let toolchain = toolchain.parent().and_then(|p| p.parent()).unwrap();
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-search=native={sdk}/usr/lib/swift");
    println!(
        "cargo:rustc-link-search=native={}/lib/swift/macosx",
        toolchain.display()
    );
    println!("cargo:rustc-link-lib=static=zephyr_enclave");
    for framework in [
        "AVFoundation",
        "CoreAudio",
        "CoreMedia",
        "CoreVideo",
        "CryptoKit",
        "Foundation",
        "LocalAuthentication",
        "Security",
        "Vision",
    ] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}
