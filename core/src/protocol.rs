//! SHIP v0 wire layout and available history.
use super::{invalid, Cursor, Position, Result, Serialize};
use serde_json::Value;
pub fn validate(hello: &str, deltas: bool) -> Result<()> {
    let abi: Value = serde_json::from_str(hello)?;
    let find = |kind: &str, key: &str| {
        abi[kind]
            .as_array()
            .and_then(|defs| defs.iter().find(|d| d["name"] == key))
            .ok_or_else(invalid)
    };
    for spec in [
        "request get_status_request_v0 get_blocks_request_v0 get_blocks_ack_request_v0",
        "result get_status_result_v0 get_blocks_result_v0",
        "action_trace action_trace_v0 action_trace_v1",
        "action_receipt action_receipt_v0",
        "transaction_trace transaction_trace_v0",
        "partial_transaction partial_transaction_v0",
        "table_delta table_delta_v0",
        "contract_row contract_row_v0",
    ] {
        let mut parts = spec.split_whitespace();
        let key = parts.next().unwrap();
        if !deltas && matches!(key, "contract_row" | "table_delta") {
            continue;
        }
        let types = &find("variants", key)?["types"];
        for (i, ty) in parts.enumerate() {
            if types[i] != ty {
                return Err(invalid());
            }
        }
    }
    for spec in include_str!("v0.txt").lines() {
        let mut parts = spec.split_whitespace();
        let key = parts.next().unwrap();
        if !deltas && matches!(key, "row" | "contract_row_v0" | "table_delta_v0") {
            continue;
        }
        let def = find("structs", key)?;
        let fields = def["fields"].as_array().ok_or_else(invalid)?;
        if !def["base"].as_str().unwrap_or("").is_empty() || fields.len() != parts.clone().count() {
            return Err(invalid());
        }
        for (field, expected) in fields.iter().zip(parts) {
            let (n, t) = expected.split_once(':').unwrap();
            if field["name"] != n || field["type"] != t {
                return Err(invalid());
            }
        }
    }
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub head: Position,
    pub lib: Position,
    pub trace_begin: u32,
    pub trace_end: u32,
    pub state_begin: u32,
    pub state_end: u32,
    pub chain_id: Option<String>,
}
impl Status {
    pub fn parse(bytes: &[u8]) -> Result<Self> {
        let mut c = Cursor(bytes);
        if c.var()? != 0 {
            return Err(invalid());
        }
        let pos = |(n, id): (u32, &[u8])| (n, hex::encode(id));
        let head = pos(c.position()?);
        let lib = pos(c.position()?);
        let mut read =
            || Ok::<_, std::io::Error>(u32::from_le_bytes(c.take(4)?.try_into().unwrap()));
        let trace_begin = read()?;
        let trace_end = read()?;
        let state_begin = read()?;
        let state_end = read()?;
        let chain_id = if c.0.is_empty() {
            None
        } else {
            Some(hex::encode(c.take(32)?))
        };
        c.finish()?;
        Ok(Self {
            head,
            lib,
            trace_begin,
            trace_end,
            state_begin,
            state_end,
            chain_id,
        })
    }
    pub fn check(&self, start: u32, chain: Option<&str>, deltas: bool) -> Result<()> {
        if chain.is_some_and(|id| {
            !self
                .chain_id
                .as_ref()
                .is_some_and(|actual| actual.eq_ignore_ascii_case(id))
        }) {
            return Err(std::io::Error::other("Unexpected SHIP chain ID"));
        }
        let available = |begin, end| {
            begin > 0
                && start >= begin
                && (start < end || start == self.head.0.saturating_add(1) && start == end)
        };
        if !available(self.trace_begin, self.trace_end)
            || deltas && !available(self.state_begin, self.state_end)
        {
            return Err(std::io::Error::other(
                "Requested block outside retained SHIP history",
            ));
        }
        Ok(())
    }
}
