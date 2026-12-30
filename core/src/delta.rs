use super::{invalid, name, Cursor, Frame, Result, Serialize};

#[derive(Debug, Serialize)]
pub struct Delta {
    pub name: String,
    pub present: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row: Option<ContractRow>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContractRow {
    pub code: String,
    pub scope: String,
    pub table: String,
    pub primary_key: String,
    pub payer: String,
    pub value: String,
}
impl ContractRow {
    pub fn parse(bytes: &[u8]) -> Result<Self> {
        let mut c = Cursor(bytes);
        if c.var()? != 0 {
            return Err(invalid());
        }
        let row = Self {
            code: name(c.number()?),
            scope: c.number()?.to_string(),
            table: name(c.number()?),
            primary_key: c.number()?.to_string(),
            payer: name(c.number()?),
            value: hex::encode(c.blob()?),
        };
        c.finish()?;
        Ok(row)
    }
}
impl<'a> Frame<'a> {
    pub fn visit_deltas(
        &self,
        mut visit: impl FnMut(&'a str, bool, &'a [u8]) -> Result<()>,
    ) -> Result<()> {
        let mut c = Cursor(self.delta_bytes.ok_or_else(invalid)?);
        for _ in 0..c.var()? {
            if c.var()? != 0 {
                return Err(invalid());
            }
            let key = std::str::from_utf8(c.blob()?).map_err(|_| invalid())?;
            for _ in 0..c.var()? {
                visit(key, c.flag()?, c.blob()?)?
            }
        }
        c.finish()
    }
    pub fn deltas(&self) -> Result<Vec<Delta>> {
        let mut rows = vec![];
        self.visit_deltas(|key, present, data| {
            let contract = key == "contract_row";
            rows.push(Delta {
                name: key.into(),
                present,
                row: contract.then(|| ContractRow::parse(data)).transpose()?,
                data: (!contract).then(|| hex::encode(data)),
            });
            Ok(())
        })?;
        Ok(rows)
    }
}
