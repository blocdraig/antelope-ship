mod plan;
use libloading::Library;
use napi::{Error, Result};
use napi_derive::napi;
use rs_abieos::Abieos;
use std::{
    cell::RefCell,
    ffi::{c_char, c_void, CStr, CString},
};
type Context = *mut c_void;
type Decode = unsafe extern "C" fn(Context, u64, *const c_char, *const c_char) -> *const c_char;
struct Cpp {
    ctx: Context,
    decode: Decode,
    destroy: unsafe extern "C" fn(Context),
    _library: Library,
}
impl Drop for Cpp {
    fn drop(&mut self) {
        unsafe { (self.destroy)(self.ctx) }
    }
}
fn err(e: impl ToString) -> Error {
    Error::from_reason(e.to_string())
}
impl Cpp {
    fn new(file: String, id: u64, abi: &str) -> Result<Self> {
        // Load the local benchmark DLL built from the pinned abieos.h. All function
        // pointers and the context are owned by the same thread-local instance.
        unsafe {
            let lib = Library::new(file).map_err(err)?;
            let decode = *lib.get::<Decode>(b"abieos_hex_to_json").map_err(err)?;
            let destroy = *lib.get(b"abieos_destroy").map_err(err)?;
            let set = *lib
                .get::<unsafe extern "C" fn(Context, u64, *const c_char) -> i32>(b"abieos_set_abi")
                .map_err(err)?;
            let ctx = lib
                .get::<unsafe extern "C" fn() -> Context>(b"abieos_create")
                .map_err(err)?();
            if ctx.is_null() {
                return Err(err("abieos_create"));
            }
            let cpp = Self {
                ctx,
                decode,
                destroy,
                _library: lib,
            };
            if set(ctx, id, CString::new(abi).map_err(err)?.as_ptr()) == 0 {
                return Err(err("abieos_set_abi"));
            }
            Ok(cpp)
        }
    }
}
struct Entry {
    cpp: Cpp,
    rs: Abieos,
    id: u64,
    ty: CString,
    plan: plan::Type,
}
thread_local! {static ENTRIES:RefCell<Vec<Entry>>=const{RefCell::new(Vec::new())};}

#[napi]
pub fn register(file: String, account: String, ty: String, abi: String) -> Result<u32> {
    let rs = Abieos::new();
    rs.set_abi_json(&account, &abi).map_err(err)?;
    let id = rs.string_to_name(&account).map_err(err)?;
    let cpp = Cpp::new(file, id, &abi)?;
    let plan = plan::compile(&serde_json::from_str(&abi).map_err(err)?, &ty, 0)?;
    let ty = CString::new(ty).map_err(err)?;
    Ok(ENTRIES.with_borrow_mut(|entries| {
        entries.push(Entry {
            cpp,
            rs,
            id,
            ty,
            plan,
        });
        entries.len() as u32 - 1
    }))
}
#[napi]
pub fn decode(mode: u32, index: u32, data: String) -> Result<String> {
    ENTRIES.with_borrow(|entries| {
        let e = entries
            .get(index as usize)
            .ok_or_else(|| err("unknown ABI"))?;
        match mode {
            0 => {
                let text = CString::new(data).map_err(err)?;
                // The context owns the result until the next call. Copy before returning.
                unsafe {
                    let ptr = (e.cpp.decode)(e.cpp.ctx, e.id, e.ty.as_ptr(), text.as_ptr());
                    if ptr.is_null() {
                        return Err(err("abieos_hex_to_json"));
                    }
                    Ok(CStr::from_ptr(ptr).to_str().map_err(err)?.to_owned())
                }
            }
            1 => {
                e.rs.hex_to_json_native(e.id, e.ty.to_str().map_err(err)?, &data)
                    .map_err(err)
            }
            2 => e.plan.decode(&hex::decode(data).map_err(err)?),
            _ => Err(err("unknown mode")),
        }
    })
}
