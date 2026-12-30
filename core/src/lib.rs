//! Structural decoder for Antelope state history v0 trace frames.
//! Enable the `client` feature for blocking WebSocket streaming.
#[cfg(feature = "client")]
pub mod client;
mod contract;
mod delta;
pub mod protocol;
pub use contract::ContractAbi;
pub use delta::*;
use serde::Serialize;
use std::io::{Error, ErrorKind, Result};

#[derive(Default, Clone, Copy)]
pub struct Filter<'a> {
    pub accounts: Option<&'a [String]>,
    pub names: Option<&'a [String]>,
    pub descendants: bool,
}

struct Cursor<'a>(&'a [u8]);
fn decimal<T: std::fmt::Display, S: serde::Serializer>(
    value: &T,
    s: S,
) -> std::result::Result<S::Ok, S::Error> {
    s.collect_str(value)
}
#[cold]
fn invalid() -> Error {
    Error::new(
        ErrorKind::InvalidData,
        "invalid or unsupported SHIP v0 data",
    )
}

impl<'a> Cursor<'a> {
    #[inline]
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let (value, rest) = self.0.split_at_checked(n).ok_or_else(invalid)?;
        self.0 = rest;
        Ok(value)
    }
    fn byte(&mut self) -> Result<u8> {
        Ok(self.take(1)?[0])
    }
    #[inline]
    fn flag(&mut self) -> Result<bool> {
        match self.byte()? {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err(invalid()),
        }
    }
    #[inline(always)]
    fn var(&mut self) -> Result<usize> {
        let first = self.byte()?;
        if first < 128 {
            return Ok(first as usize);
        }
        self.var_tail(first)
    }
    // Keep the multi-byte path out of each inlined single-byte read.
    #[inline(never)]
    fn var_tail(&mut self, first: u8) -> Result<usize> {
        let mut n = usize::from(first & 127);
        for shift in [7, 14, 21, 28] {
            let b = self.byte()?;
            if shift == 28 && b > 15 {
                return Err(invalid());
            }
            n |= usize::from(b & 127) << shift;
            if b < 128 {
                return Ok(n);
            }
        }
        Err(invalid())
    }
    #[inline]
    fn blob(&mut self) -> Result<&'a [u8]> {
        let n = self.var()?;
        self.take(n)
    }
    #[inline]
    fn optional_blob(&mut self) -> Result<Option<&'a [u8]>> {
        self.flag()?.then(|| self.blob()).transpose()
    }
    #[inline]
    fn array(&mut self, width: usize) -> Result<&'a [u8]> {
        let n = self.var()?.checked_mul(width).ok_or_else(invalid)?;
        self.take(n)
    }
    #[inline]
    fn number(&mut self) -> Result<u64> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
    fn position(&mut self) -> Result<(u32, &'a [u8])> {
        Ok((
            u32::from_le_bytes(self.take(4)?.try_into().unwrap()),
            self.take(32)?,
        ))
    }
    #[inline]
    fn errors(&mut self) -> Result<bool> {
        if let [0, 0, rest @ ..] = self.0 {
            self.0 = rest;
            return Ok(false);
        }
        let exception = self.optional_blob()?.is_some();
        let code = self.flag()?;
        if code {
            self.take(8)?;
        }
        Ok(exception || code)
    }
    fn finish(self) -> Result<()> {
        if self.0.is_empty() {
            Ok(())
        } else {
            Err(invalid())
        }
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

#[derive(Debug, Serialize)]
pub struct Action {
    pub ordinal: usize,
    pub parent: usize,
    pub receiver: String,
    pub account: String,
    pub name: String,
    pub data: String,
    pub sequence: Option<String>,
    #[serde(flatten)]
    pub details: Option<ActionDetails>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionDetails {
    pub authorization: Vec<Permission>,
    pub receipt_receiver: Option<String>,
    pub context_free: bool,
    pub failed: bool,
    pub elapsed_us: String,
    pub console: String,
    pub return_value: Option<String>,
    pub ram_deltas: Vec<(String, String)>,
}
#[derive(Debug, Serialize)]
pub struct Permission {
    pub actor: String,
    pub permission: String,
}
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub cpu_usage_us: u32,
    pub net_usage_words: usize,
    #[serde(serialize_with = "decimal")]
    pub elapsed_us: i64,
    #[serde(serialize_with = "decimal")]
    pub net_usage: u64,
    pub scheduled: bool,
}
#[derive(Debug, Serialize)]
pub struct Transaction {
    pub id: String,
    pub ordered: Vec<Action>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<Usage>,
}
pub type Position = (u32, String);
#[derive(Debug, Serialize)]
pub struct Block {
    pub block: Position,
    pub previous: Option<Position>,
    pub head: Position,
    pub lib: Position,
    pub timestamp: Option<u64>,
    pub transactions: Vec<Transaction>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deltas: Option<Vec<Delta>>,
}

/// Packed Antelope permission level.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Authorization {
    pub actor: u64,
    pub permission: u64,
}

/// Names are packed u64 values. Payload and permission bytes borrow the input.
#[derive(Debug, Clone, Copy)]
pub struct ActionRef<'a> {
    pub ordinal: usize,
    pub parent: usize,
    pub receiver: u64,
    pub account: u64,
    pub name: u64,
    pub data: &'a [u8],
    pub sequence: Option<u64>,
    pub receipt_receiver: Option<u64>,
    pub context_free: bool,
    pub failed: bool,
    pub elapsed_us: i64,
    pub console: &'a [u8],
    pub return_value: Option<&'a [u8]>,
    pub ram_deltas: &'a [u8],
    pub usage: Usage,
    /// Consecutive little-endian actor/permission pairs without a length prefix.
    pub authorization: &'a [u8],
}

impl ActionRef<'_> {
    pub fn authorizations(&self) -> impl ExactSizeIterator<Item = Authorization> + '_ {
        self.authorization
            .as_chunks::<16>()
            .0
            .iter()
            .map(|pair| Authorization {
                actor: u64::from_le_bytes(pair[..8].try_into().unwrap()),
                permission: u64::from_le_bytes(pair[8..].try_into().unwrap()),
            })
    }
}

#[derive(Debug, Clone, Copy)]
pub enum Event<'a> {
    Action(ActionRef<'a>),
    /// Emitted even if no action passed the visitor's selection.
    EndTransaction,
}

// Inline into the visitor so unused ActionRef fields need not be materialized.
#[inline(always)]
fn action<'a>(
    c: &mut Cursor<'a>,
    primary_only: bool,
    usage: Usage,
) -> Result<Option<ActionRef<'a>>> {
    // A v1 action with single-byte ordinals and a v0 receipt is the common case.
    let (v1, ordinal, parent, has_receipt) = match c.0 {
        [1, ordinal, parent, 1, 0, rest @ ..] if (ordinal | parent) < 128 => {
            c.0 = rest;
            (true, usize::from(*ordinal), usize::from(*parent), true)
        }
        _ => {
            let version = c.flag()?;
            let ordinal = c.var()?;
            let parent = c.var()?;
            let present = c.flag()?;
            if present && c.var()? != 0 {
                return Err(invalid());
            }
            (version, ordinal, parent, present)
        }
    };
    let mut receipt = None;
    let sequence = if has_receipt {
        receipt = Some(c.number()?);
        let receipt_data = c.take(48)?;
        let seq = u64::from_le_bytes(receipt_data[32..40].try_into().unwrap());
        c.array(16)?;
        c.var()?;
        c.var()?;
        Some(seq)
    } else {
        None
    };
    let names = c.take(24)?;
    let receiver = u64::from_le_bytes(names[..8].try_into().unwrap());
    let account = u64::from_le_bytes(names[8..16].try_into().unwrap());
    let method = u64::from_le_bytes(names[16..].try_into().unwrap());
    let authorization = c.array(16)?;
    let data = c.blob()?;
    let context_free = c.flag()?;
    let elapsed_us = c.number()? as i64;
    // Common v1 suffix: empty console, RAM deltas, exception, error code and return value.
    let (console, ram_deltas, failed, return_value) = match c.0 {
        [0, 0, 0, 0, 0, rest @ ..] if v1 => {
            c.0 = rest;
            let empty: &[u8] = &[];
            (empty, empty, false, Some(empty))
        }
        _ => (
            c.blob()?,
            c.array(16)?,
            c.errors()?,
            v1.then(|| c.blob()).transpose()?,
        ),
    };
    if primary_only && (context_free || failed || receipt != Some(receiver) || receiver != account)
    {
        return Ok(None);
    }
    Ok(Some(ActionRef {
        ordinal,
        parent,
        receiver,
        account,
        name: method,
        data,
        sequence,
        authorization,
        receipt_receiver: receipt,
        context_free,
        failed,
        elapsed_us,
        console,
        return_value,
        ram_deltas,
        usage,
    }))
}

fn transaction<'a, const PRIMARY: bool>(
    c: &mut Cursor<'a>,
    visit: &mut impl FnMut(&'a [u8], Event<'a>) -> Result<()>,
    depth: u8,
) -> Result<()> {
    if depth > 8 {
        return Err(invalid());
    }
    if c.var()? != 0 {
        return Err(invalid());
    }
    let id = c.take(32)?;
    let executed = c.byte()? == 0 && depth == 0;
    let usage = Usage {
        cpu_usage_us: u32::from_le_bytes(c.take(4)?.try_into().unwrap()),
        net_usage_words: c.var()?,
        elapsed_us: c.number()? as i64,
        net_usage: c.number()?,
        scheduled: c.flag()?,
    };
    for _ in 0..c.var()? {
        if let Some(a) = action(c, PRIMARY, usage)? {
            if executed {
                if PRIMARY && (a.ordinal == 0 || a.parent >= a.ordinal) {
                    return Err(invalid());
                }
                visit(id, Event::Action(a))?;
            }
        }
    }
    // No RAM delta, exception, error code, failed trace or partial transaction.
    if let [0, 0, 0, 0, 0, rest @ ..] = c.0 {
        c.0 = rest;
    } else {
        if c.flag()? {
            c.take(16)?;
        }
        if c.errors()? && executed && PRIMARY {
            return Err(invalid());
        }
        if c.flag()? {
            transaction::<PRIMARY>(c, visit, depth + 1)?;
        }
        if c.flag()? {
            if c.var()? != 0 {
                return Err(invalid());
            }
            c.take(10)?;
            c.var()?;
            c.byte()?;
            c.var()?;
            for _ in 0..c.var()? {
                c.take(2)?;
                c.blob()?;
            }
            for _ in 0..c.var()? {
                match c.var()? {
                    0 | 1 => {
                        c.take(65)?;
                    }
                    2 => {
                        // WebAuthn includes authenticator data and client JSON after the R1 signature.
                        c.take(65)?;
                        c.blob()?;
                        c.blob()?;
                    }
                    _ => return Err(invalid()),
                }
            }
            for _ in 0..c.var()? {
                c.blob()?;
            }
        }
    }
    if executed {
        visit(id, Event::EndTransaction)?;
    }
    Ok(())
}

pub type PositionRef<'a> = (u32, &'a [u8]);

/// Borrowed SHIP v0 envelope. Trace validation happens during traversal.
#[derive(Debug)]
pub struct Frame<'a> {
    pub block: PositionRef<'a>,
    pub previous: Option<PositionRef<'a>>,
    pub head: PositionRef<'a>,
    pub lib: PositionRef<'a>,
    pub timestamp: Option<u64>,
    /// Borrowed signed block, when requested, for consumer-side header validation.
    pub signed_block: Option<&'a [u8]>,
    traces: &'a [u8],
    pub delta_bytes: Option<&'a [u8]>,
}

impl<'a> Frame<'a> {
    pub fn parse(data: &'a [u8]) -> Result<Self> {
        Self::parse_optional(data)?.ok_or_else(invalid)
    }

    /// Like `parse`, but return None for a complete result with no block or payloads.
    pub fn parse_optional(data: &'a [u8]) -> Result<Option<Self>> {
        let mut c = Cursor(data);
        if c.var()? != 1 {
            return Err(invalid());
        }
        let head = c.position()?;
        let lib = c.position()?;
        if !c.flag()? {
            // No previous block, signed block, traces or deltas on a heartbeat.
            if c.take(4)? != [0; 4] {
                return Err(invalid());
            }
            c.finish()?;
            return Ok(None);
        }
        let block = c.position()?;
        let previous = c.flag()?.then(|| c.position()).transpose()?;
        let signed_block = c.optional_blob()?;
        let slot = signed_block
            .map(|b| {
                b.get(..4)
                    .map(|s| u32::from_le_bytes(s.try_into().unwrap()))
                    .ok_or_else(invalid)
            })
            .transpose()?;
        let traces = c.optional_blob()?.ok_or_else(invalid)?;
        let delta_bytes = c.optional_blob()?;
        c.finish()?;
        Ok(Some(Self {
            block,
            previous,
            head,
            lib,
            timestamp: slot.map(|s| 946684800000 + u64::from(s) * 500),
            signed_block,
            traces,
            delta_bytes,
        }))
    }

    /// Visit successful, non-context-free primary actions with matching receipts
    /// in executed top-level transactions. The callback receives the raw 32-byte
    /// transaction ID and each event in wire order. Discard staged effects on
    /// error: malformed input can be detected after earlier callbacks.
    pub fn visit_actions(
        &self,
        visit: impl FnMut(&'a [u8], Event<'a>) -> Result<()>,
    ) -> Result<()> {
        visit_traces(self.traces, visit)
    }

    fn walk<const PRIMARY: bool>(
        &self,
        visit: impl FnMut(&'a [u8], Event<'a>) -> Result<()>,
    ) -> Result<u32> {
        walk_traces::<PRIMARY>(self.traces, visit)
    }
}

/// Apply the same selection and validation as `Frame::visit_actions` to a packed
/// transaction_trace array without a block envelope.
pub fn visit_traces<'a>(
    data: &'a [u8],
    visit: impl FnMut(&'a [u8], Event<'a>) -> Result<()>,
) -> Result<()> {
    walk_traces::<true>(data, visit).map(|_| ())
}

fn walk_traces<'a, const PRIMARY: bool>(
    data: &'a [u8],
    mut visit: impl FnMut(&'a [u8], Event<'a>) -> Result<()>,
) -> Result<u32> {
    let mut traces = Cursor(data);
    let count = traces.var()?;
    for _ in 0..count {
        transaction::<PRIMARY>(&mut traces, &mut visit, 0)?;
    }
    traces.finish()?;
    Ok(count as u32)
}

/// Decode executed transactions in wire order. Action payloads are lowercase hex.
pub fn decode(data: &[u8], filter: Filter) -> Result<Block> {
    decode_extended(data, filter, false, false)
}
pub fn decode_extended(data: &[u8], filter: Filter, details: bool, deltas: bool) -> Result<Block> {
    let frame = Frame::parse(data)?;
    let mut usage = None;
    let mut transactions = Vec::new();
    let mut actions = Vec::new();
    let mut selected = std::collections::HashSet::new();
    frame.walk::<false>(|id, event| {
        let Event::Action(a) = event else {
            if !actions.is_empty() {
                transactions.push(Transaction {
                    id: hex::encode(id),
                    ordered: std::mem::take(&mut actions),
                    usage,
                });
            }
            selected.clear();
            return Ok(());
        };
        let account = name(a.account);
        let inherited = filter.descendants && selected.contains(&a.parent);
        if !inherited && filter.accounts.is_some_and(|list| !list.contains(&account)) {
            return Ok(());
        }
        let method = name(a.name);
        if !inherited && filter.names.is_some_and(|list| !list.contains(&method)) {
            return Ok(());
        }
        if a.ordinal == 0 || a.parent >= a.ordinal {
            return Err(invalid());
        }
        if filter.descendants {
            selected.insert(a.ordinal);
        }
        if details {
            usage = Some(a.usage);
        }
        actions.push(Action {
            details: details.then(|| ActionDetails {
                authorization: a
                    .authorizations()
                    .map(|p| Permission {
                        actor: name(p.actor),
                        permission: name(p.permission),
                    })
                    .collect(),
                receipt_receiver: a.receipt_receiver.map(name),
                context_free: a.context_free,
                failed: a.failed,
                elapsed_us: a.elapsed_us.to_string(),
                console: String::from_utf8_lossy(a.console).into_owned(),
                return_value: a.return_value.map(hex::encode),
                ram_deltas: a
                    .ram_deltas
                    .as_chunks::<16>()
                    .0
                    .iter()
                    .map(|p| {
                        (
                            name(u64::from_le_bytes(p[..8].try_into().unwrap())),
                            i64::from_le_bytes(p[8..].try_into().unwrap()).to_string(),
                        )
                    })
                    .collect(),
            }),
            ordinal: a.ordinal,
            parent: a.parent,
            receiver: name(a.receiver),
            account,
            name: method,
            data: hex::encode(a.data),
            sequence: a.sequence.map(|s| s.to_string()),
        });
        Ok(())
    })?;
    let pos = |(n, id): PositionRef| (n, hex::encode(id));
    Ok(Block {
        block: pos(frame.block),
        previous: frame.previous.map(pos),
        head: pos(frame.head),
        lib: pos(frame.lib),
        timestamp: frame.timestamp,
        transactions,
        deltas: deltas.then(|| frame.deltas()).transpose()?,
    })
}

/// Walk the frame without materializing traces. Counts all top-level transactions.
pub fn scan_transactions(data: &[u8]) -> Result<u32> {
    Frame::parse(data)?.walk::<false>(|_, _| Ok(()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn optional_result_requires_complete_heartbeat() {
        let mut data = vec![0; 78];
        data[0] = 1;
        assert!(Frame::parse_optional(&data).unwrap().is_none());
        assert!(Frame::parse(&data).is_err());
        assert!(Frame::parse_optional(&data[..77]).is_err());
        data[75] = 1;
        assert!(Frame::parse_optional(&data).is_err());
        data[75] = 0;
        data.push(0);
        assert!(Frame::parse_optional(&data).is_err());
    }
    #[test]
    fn receipt_header_variants() {
        for (header, ordinal, parent) in [
            (&[1, 127, 126, 1, 0][..], 127, 126),
            (&[1, 128, 1, 0, 1, 0], 128, 0),
            (&[1, 129, 1, 128, 1, 1, 0], 129, 128),
            (&[0, 1, 0, 1, 0], 1, 0),
        ] {
            let mut trace = vec![0; 56];
            trace.push(1);
            trace.extend(header);
            trace.extend([0; 8 + 48 + 3]); // v0 receipt, no auth sequences
            trace.extend([0; 24 + 2 + 1 + 8 + 4]); // empty action
            if header[0] == 1 {
                trace.push(0);
            }
            trace.extend([0; 5]);
            let mut cursor = Cursor(&trace);
            let mut seen = None;
            transaction::<true>(
                &mut cursor,
                &mut |_, event| {
                    if let Event::Action(a) = event {
                        seen = Some((a.ordinal, a.parent, a.sequence));
                    }
                    Ok(())
                },
                0,
            )
            .unwrap();
            cursor.finish().unwrap();
            assert_eq!(seen, Some((ordinal, parent, Some(0))));
            trace[56 + header.len()] = 1; // unknown receipt variant
            assert!(transaction::<true>(&mut Cursor(&trace), &mut |_, _| Ok(()), 0).is_err());
        }
    }

    #[test]
    fn action_suffix_boundaries() {
        for version in [0, 1] {
            // Empty executed trace header, one action without a receipt.
            let mut trace = vec![0; 56];
            trace.extend([1, version, 1, 0, 0]);
            trace.extend([0; 24 + 2 + 1 + 8]); // names, auth, data, context flag, elapsed
            let suffix = trace.len();
            trace.resize(suffix + 4 + version as usize + 5, 0);
            let mut cursor = Cursor(&trace);
            let mut seen = 0;
            transaction::<false>(
                &mut cursor,
                &mut |_, event| {
                    if let Event::Action(a) = event {
                        seen += 1;
                        assert_eq!(a.return_value, (version == 1).then_some(&[][..]));
                        assert!(a.console.is_empty() && a.ram_deltas.is_empty() && !a.failed);
                    }
                    Ok(())
                },
                0,
            )
            .unwrap();
            cursor.finish().unwrap();
            assert_eq!(seen, 1);
            for end in suffix..trace.len() {
                assert!(
                    transaction::<false>(&mut Cursor(&trace[..end]), &mut |_, _| Ok(()), 0)
                        .is_err()
                );
            }
            trace[suffix + 2] = 2; // invalid exception flag
            assert!(transaction::<false>(&mut Cursor(&trace), &mut |_, _| Ok(()), 0).is_err());
        }
    }

    #[test]
    fn varuint_boundaries() {
        for (bytes, expected) in [
            (&[127][..], 127),
            (&[128, 1], 128),
            (&[255, 255, 255, 255, 15], u32::MAX as usize),
        ] {
            let mut c = Cursor(bytes);
            assert_eq!(c.var().unwrap(), expected);
            c.finish().unwrap();
        }
    }

    #[test]
    fn partial_transaction_webauthn() {
        let mut trace = vec![0; 61];
        trace.push(1); // partial transaction present
        trace.extend([0; 15]); // variant, header and empty extensions
        trace.push(1); // signature count
        let kind = trace.len();
        trace.push(2);
        trace.extend([0; 65]);
        trace.extend([1, 42, 2, b'{', b'}', 0]); // auth data, JSON, empty context-free data
        let parse = |bytes: &[u8]| -> Result<()> {
            let mut c = Cursor(bytes);
            transaction::<true>(&mut c, &mut |_, _| Ok(()), 0)?;
            c.finish()
        };
        parse(&trace).unwrap();
        assert!(parse(&trace[..trace.len() - 2]).is_err());
        trace[kind] = 3;
        assert!(parse(&trace).is_err());
    }

    #[test]
    fn visitor_stops_on_callback_error() {
        // Two empty executed transaction traces, with no optional fields.
        let mut traces = vec![2];
        traces.resize(1 + 2 * 62, 0);
        let frame = Frame {
            block: (1, &[0; 32]),
            previous: None,
            head: (1, &[0; 32]),
            lib: (1, &[0; 32]),
            timestamp: None,
            signed_block: None,
            traces: &traces,
            delta_bytes: None,
        };
        let mut calls = 0;
        let error = frame
            .visit_actions(|id, event| {
                assert!(matches!(event, Event::EndTransaction));
                assert_eq!(id.as_ptr(), traces[2..].as_ptr());
                calls += 1;
                Err(Error::other("stop"))
            })
            .unwrap_err();
        assert_eq!(calls, 1);
        assert_eq!(error.to_string(), "stop");
    }
    #[test]
    fn invalid_varuints() {
        for bytes in [&[128][..], &[255, 255, 255, 255, 16]] {
            assert!(Cursor(bytes).var().is_err())
        }
    }
    #[test]
    fn names() {
        assert_eq!(name(u64::MAX), "zzzzzzzzzzzzj");
        assert_eq!(name(0), "");
    }
}
