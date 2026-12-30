fn main() {
    napi_build::setup();
    // Mach-O otherwise uses the linker's absolute output path as its install name.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-link-arg-cdylib=-Wl,-install_name,@rpath/ship.node");
    }
    // MSVC otherwise records absolute object paths in a separate PDB.
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
        && std::env::var("DEBUG").as_deref() == Ok("false")
    {
        println!("cargo:rustc-link-arg-cdylib=/DEBUG:NONE");
    }
}
