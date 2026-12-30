// Benchmark-only dynamic ABI subset. Compile once from the snapshot.
use super::{err, Result};
use serde_json::Value;
pub enum Type {
    Struct(Vec<(String, Type)>),
    Array(Box<Type>),
    Variant(Vec<(String, Type)>),
    Primitive(String),
}
pub fn compile(abi: &Value, name: &str, depth: u8) -> Result<Type> {
    if depth > 24 {
        return Err(err("recursive type"));
    }
    let child = |s: &str| compile(abi, s, depth + 1);
    if let Some(inner) = name.strip_suffix("[]") {
        return Ok(Type::Array(Box::new(child(inner)?)));
    }
    for a in abi["types"].as_array().into_iter().flatten() {
        if a["new_type_name"] == name {
            return child(a["type"].as_str().unwrap());
        }
    }
    for s in abi["structs"].as_array().into_iter().flatten() {
        if s["name"] == name {
            if s["base"] != "" {
                return Err(err("unsupported inheritance"));
            }
            let mut fields = Vec::new();
            for f in s["fields"].as_array().unwrap() {
                fields.push((
                    f["name"].as_str().unwrap().to_string(),
                    child(f["type"].as_str().unwrap())?,
                ))
            }
            return Ok(Type::Struct(fields));
        }
    }
    for s in abi["variants"].as_array().into_iter().flatten() {
        if s["name"] == name {
            let mut variants = Vec::new();
            for t in s["types"].as_array().unwrap() {
                let n = t.as_str().unwrap();
                variants.push((n.to_owned(), child(n)?))
            }
            return Ok(Type::Variant(variants));
        }
    }
    Ok(Type::Primitive(name.to_owned()))
}
fn take<'a>(input: &mut &'a [u8], n: usize) -> Result<&'a [u8]> {
    let (a, b) = input
        .split_at_checked(n)
        .ok_or_else(|| err("short payload"))?;
    *input = b;
    Ok(a)
}
fn var(input: &mut &[u8]) -> Result<usize> {
    let mut n = 0;
    for i in 0..5 {
        let b = take(input, 1)?[0];
        if i == 4 && b > 15 {
            return Err(err("overflow"));
        }
        n |= usize::from(b & 127) << (7 * i);
        if b < 128 {
            return Ok(n);
        }
    }
    Err(err("invalid varuint"))
}
impl Type {
    pub fn decode(&self, mut bytes: &[u8]) -> Result<String> {
        let value = self.read(&mut bytes)?;
        if !bytes.is_empty() {
            return Err(err("trailing bytes"));
        }
        Ok(value.to_string())
    }
    fn read(&self, b: &mut &[u8]) -> Result<Value> {
        macro_rules! num {
            ($t:ty) => {
                <$t>::from_le_bytes(take(b, std::mem::size_of::<$t>())?.try_into().unwrap())
            };
        }
        Ok(match self {
            Self::Struct(fields) => {
                let mut obj = serde_json::Map::new();
                for (key, ty) in fields {
                    obj.insert(key.clone(), ty.read(b)?);
                }
                Value::Object(obj)
            }
            Self::Variant(types) => {
                let (tag, ty) = types.get(var(b)?).ok_or_else(|| err("variant"))?;
                Value::Array(vec![tag.clone().into(), ty.read(b)?])
            }
            Self::Array(ty) => {
                let mut out = Vec::new();
                for _ in 0..var(b)? {
                    out.push(ty.read(b)?)
                }
                Value::Array(out)
            }
            Self::Primitive(p) => match p.as_str() {
                "string" => {
                    let n = var(b)?;
                    std::str::from_utf8(take(b, n)?).map_err(err)?.into()
                }
                "int32" => num!(i32).into(),
                "uint64" => num!(u64).to_string().into(),
                "uint16" => num!(u16).into(),
                "uint8" => num!(u8).into(),
                "name" => name(num!(u64)).into(),
                "asset" => {
                    let amount = num!(i64);
                    let precision = num!(u8) as usize;
                    let symbol = std::str::from_utf8(take(b, 7)?)
                        .map_err(err)?
                        .trim_end_matches(char::from(0));
                    let mut digits =
                        format!("{:0width$}", amount.unsigned_abs(), width = precision + 1);
                    if precision > 0 {
                        digits.insert(digits.len() - precision, '.')
                    }
                    if amount < 0 {
                        digits.insert(0, '-')
                    }
                    format!("{digits} {symbol}").into()
                }
                _ => return Err(err(format!("unsupported {p}"))),
            },
        })
    }
}
fn name(n: u64) -> String {
    let alphabet = b".12345abcdefghijklmnopqrstuvwxyz";
    let mut s = String::new();
    for i in 0..13 {
        let index = if i == 12 {
            n & 15
        } else {
            (n >> (59 - 5 * i)) & 31
        };
        s.push(alphabet[index as usize] as char);
    }
    s.truncate(s.trim_end_matches('.').len());
    s
}
