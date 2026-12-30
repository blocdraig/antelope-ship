fn main() {
    napi_build::setup();
    // MSVC otherwise records absolute object paths in a separate PDB.
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
        && std::env::var("DEBUG").as_deref() == Ok("false")
    {
        println!("cargo:rustc-link-arg-cdylib=/DEBUG:NONE");
    }
}
