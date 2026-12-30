use rs_abieos::AbiHandle;
use serde::Deserialize;
use std::{
    collections::HashMap,
    io::{Error, ErrorKind, Result},
};

#[derive(Deserialize)]
struct Definition {
    #[serde(default)]
    actions: Vec<ActionType>,
    #[serde(default)]
    tables: Vec<ActionType>,
    #[serde(default)]
    action_results: Vec<ActionType>,
}

#[derive(Deserialize)]
struct ActionType {
    name: String,
    #[serde(rename = "type", alias = "result_type")]
    ty: String,
}

/// A single contract ABI version. Keep one instance per contract and worker.
pub struct ContractAbi {
    handle: AbiHandle,
    actions: HashMap<String, String>,
    tables: HashMap<String, String>,
    results: HashMap<String, String>,
    scratch: Vec<u8>,
}

fn invalid(reason: impl ToString) -> Error {
    Error::new(ErrorKind::InvalidData, reason.to_string())
}

impl ContractAbi {
    pub fn from_json(json: &str) -> Result<Self> {
        let definition: Definition = serde_json::from_str(json).map_err(invalid)?;
        let mut actions = HashMap::new();
        for action in definition.actions {
            if actions.insert(action.name, action.ty).is_some() {
                return Err(invalid("Duplicate ABI action"));
            }
        }
        Ok(Self {
            handle: AbiHandle::from_json(json).map_err(invalid)?,
            actions,
            tables: definition
                .tables
                .into_iter()
                .map(|t| (t.name, t.ty))
                .collect(),
            results: definition
                .action_results
                .into_iter()
                .map(|t| (t.name, t.ty))
                .collect(),
            scratch: Vec::new(),
        })
    }

    /// Decode a payload using the declared action type, returning abieos JSON.
    pub fn decode_action(&mut self, name: &str, data: &[u8]) -> Result<String> {
        let ty = self
            .actions
            .get(name)
            .ok_or_else(|| invalid("Missing ABI action"))?;
        Self::checked(&mut self.handle, &mut self.scratch, ty, data)
    }
    pub fn decode_table(&mut self, name: &str, data: &[u8]) -> Result<String> {
        let ty = self
            .tables
            .get(name)
            .ok_or_else(|| invalid("Missing ABI table"))?;
        Self::checked(&mut self.handle, &mut self.scratch, ty, data)
    }
    pub fn decode_result(&mut self, name: &str, data: &[u8]) -> Result<String> {
        let ty = self
            .results
            .get(name)
            .ok_or_else(|| invalid("Missing ABI result"))?;
        Self::checked(&mut self.handle, &mut self.scratch, ty, data)
    }
    pub fn encode(&mut self, ty: &str, json: &str) -> Result<Vec<u8>> {
        self.handle.json_to_bin(ty, json).map_err(invalid)
    }
    fn checked(
        handle: &mut AbiHandle,
        scratch: &mut Vec<u8>,
        ty: &str,
        data: &[u8],
    ) -> Result<String> {
        let json = handle.bin_to_json(ty, data).map_err(invalid)?;
        // rs_abieos 0.7 accepts a valid prefix and exposes no reader offset.
        // Require an exact round trip so stale schemas cannot silently drop fields.
        handle
            .json_to_bin_into(ty, &json, scratch)
            .map_err(invalid)?;
        if scratch.len() < data.len() && data.starts_with(scratch) {
            return Err(invalid("Trailing action bytes"));
        }
        if scratch.as_slice() != data {
            return Err(invalid("Action does not round-trip through ABI"));
        }
        Ok(json)
    }

    pub fn decode_hex(&mut self, name: &str, data: &str) -> Result<String> {
        let bytes = hex::decode(data).map_err(|_| invalid("Invalid action hex"))?;
        self.decode_action(name, &bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tables_results_and_encoding() {
        let mut abi=ContractAbi::from_json(r#"{"version":"eosio::abi/1.2","types":[],"structs":[{"name":"item","base":"","fields":[{"name":"id","type":"uint32"}]}],"actions":[{"name":"play","type":"item","ricardian_contract":""}],"tables":[{"name":"items","type":"item","index_type":"i64","key_names":[],"key_types":[]}],"action_results":[{"name":"play","result_type":"uint32"}]}"#).unwrap();
        let bytes = abi.encode("item", r#"{"id":7}"#).unwrap();
        assert_eq!(abi.decode_table("items", &bytes).unwrap(), r#"{"id":7}"#);
        assert_eq!(abi.decode_result("play", &bytes).unwrap(), "7");
        assert!(abi.decode_result("play", &[1; 5]).is_err());
    }
    #[test]
    fn decode_alias_and_reuse_after_failure() {
        let mut abi = ContractAbi::from_json(
            r#"{
          "version":"eosio::abi/1.1",
          "types":[{"new_type_name":"counter","type":"uint64"}],
          "structs":[{"name":"row","base":"","fields":[{"name":"n","type":"counter"}]}],
          "actions":[{"name":"log","type":"row","ricardian_contract":""}]
        }"#,
        )
        .unwrap();
        assert!(abi.decode_action("log", &[0; 9]).is_err());
        assert!(abi.decode_action("missing", &[0; 8]).is_err());
        assert_eq!(
            abi.decode_action("log", &u64::MAX.to_le_bytes()).unwrap(),
            r#"{"n":"18446744073709551615"}"#
        );
    }
}
