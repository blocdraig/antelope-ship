use antelope_ship::{decode_extended, scan_transactions, ContractAbi, Filter};
use napi::{bindgen_prelude::Buffer, Error, Result};
use napi_derive::napi;

#[napi]
pub struct NativeAbi {
    abi: ContractAbi,
}

#[napi]
impl NativeAbi {
    #[napi(constructor)]
    pub fn new(json: String) -> Result<Self> {
        let abi = ContractAbi::from_json(&json).map_err(|e| Error::from_reason(e.to_string()))?;
        Ok(Self { abi })
    }

    #[napi]
    pub fn decode(&mut self, name: String, data: String) -> Result<String> {
        self.abi
            .decode_hex(&name, &data)
            .map_err(|e| Error::from_reason(e.to_string()))
    }
}

#[napi]
pub fn select(
    data: Buffer,
    accounts: Option<Vec<String>>,
    names: Option<Vec<String>>,
    descendants: bool,
    details: Option<bool>,
    deltas: Option<bool>,
) -> Result<String> {
    let filter = Filter {
        accounts: accounts.as_deref(),
        names: names.as_deref(),
        descendants,
    };
    let block = decode_extended(
        &data,
        filter,
        details.unwrap_or(false),
        deltas.unwrap_or(false),
    )
    .map_err(|e| Error::from_reason(e.to_string()))?;
    serde_json::to_string(&block).map_err(|e| Error::from_reason(e.to_string()))
}

#[napi]
pub fn scan(data: Buffer) -> Result<u32> {
    scan_transactions(&data).map_err(|e| Error::from_reason(e.to_string()))
}
#[napi]
pub fn handshake(json: String, deltas: bool) -> Result<()> {
    antelope_ship::protocol::validate(&json, deltas)
        .map_err(|_| Error::from_reason("Incompatible SHIP v0 handshake"))
}
#[napi]
pub fn status(data: Buffer, start: u32, chain: Option<String>, deltas: bool) -> Result<String> {
    let status = antelope_ship::protocol::Status::parse(&data)
        .map_err(|e| Error::from_reason(e.to_string()))?;
    if start != 0 {
        status
            .check(start, chain.as_deref(), deltas)
            .map_err(|e| Error::from_reason(e.to_string()))?;
    }
    serde_json::to_string(&status).map_err(|e| Error::from_reason(e.to_string()))
}
