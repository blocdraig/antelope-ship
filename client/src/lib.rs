//! Blocking irreversible SHIP transport. The callback owns commit boundaries.
use antelope_ship::{
    protocol::{validate, Status},
    Frame,
};
use std::{
    io::{self, Result},
    net::{TcpStream, ToSocketAddrs},
    time::{Duration, Instant},
};
use tungstenite::{stream::MaybeTlsStream, Message, WebSocket};
type Socket = WebSocket<MaybeTlsStream<TcpStream>>;
#[derive(Debug, Clone)]
pub struct Client {
    pub endpoints: Vec<String>,
    pub chain_id: Option<String>,
    pub window: u32,
    pub ack_batch: u32,
    pub deltas: bool,
    pub retries: u32,
    pub timeout: Duration,
    pub retry_delay: Duration,
}
#[derive(Debug, Default)]
pub struct Metrics {
    pub blocks: u64,
    pub bytes: u64,
    pub reconnects: u32,
    pub lag: u32,
    pub elapsed: Duration,
}
impl Client {
    pub fn new(endpoint: impl Into<String>) -> Self {
        Self {
            endpoints: vec![endpoint.into()],
            chain_id: None,
            window: 1,
            ack_batch: 1,
            deltas: false,
            retries: 3,
            timeout: Duration::from_secs(30),
            retry_delay: Duration::from_millis(500),
        }
    }
    fn open(&self, index: usize) -> Result<(Socket, Status)> {
        let endpoint = self
            .endpoints
            .get(index)
            .ok_or_else(|| io::Error::other("Missing endpoint"))?;
        let uri = endpoint
            .parse::<tungstenite::http::Uri>()
            .map_err(io::Error::other)?;
        let port = match uri.scheme_str() {
            Some("ws") => 80,
            Some("wss") => 443,
            _ => return Err(io::Error::other("Expected ws or wss")),
        };
        let host = uri
            .host()
            .ok_or_else(|| io::Error::other("Missing SHIP host"))?
            .trim_matches(['[', ']']);
        let mut tcp = Err(io::Error::other("No addresses for host"));
        for addr in (host, uri.port_u16().unwrap_or(port)).to_socket_addrs()? {
            tcp = TcpStream::connect_timeout(&addr, self.timeout);
            if tcp.is_ok() {
                break;
            }
        }
        let tcp = tcp?;
        tcp.set_read_timeout(Some(self.timeout))?;
        tcp.set_write_timeout(Some(self.timeout))?;
        let (mut ws, _) = tungstenite::client_tls(endpoint.as_str(), tcp)
            .map_err(|e| io::Error::other(e.to_string()))?;
        validate(
            std::str::from_utf8(&receive(&mut ws)?).map_err(io::Error::other)?,
            self.deltas,
        )?;
        ws.send(Message::binary(vec![0]))
            .map_err(io::Error::other)?;
        let status = Status::parse(&receive(&mut ws)?)?;
        Ok((ws, status))
    }
    pub fn status(&self) -> Result<Status> {
        self.open(0).map(|(_, s)| s)
    }
    /// Read [start,end). A failed consumer or data validation stops delivery.
    pub fn stream(
        &self,
        start: u32,
        end: u32,
        previous: Option<[u8; 32]>,
        mut consume: impl FnMut(Frame<'_>, &Metrics) -> Result<()>,
    ) -> Result<Metrics> {
        if start == 0
            || start >= end
            || self.endpoints.is_empty()
            || self.ack_batch == 0
            || self.ack_batch > self.window
        {
            return Err(io::Error::other("Invalid range, endpoints or window"));
        }
        let began = Instant::now();
        let mut metrics = Metrics::default();
        let mut next = start;
        let mut last = previous;
        let mut chain = self.chain_id.clone();
        let mut failures = 0;
        let mut endpoint = 0;
        loop {
            let mut terminal = false;
            let attempt = (|| -> Result<()> {
                let (mut ws, status) = self.open(endpoint)?;
                status.check(next, chain.as_deref(), self.deltas)?;
                chain = status.chain_id;
                let mut request = vec![1];
                for n in [next, end, self.window] {
                    request.extend(n.to_le_bytes())
                }
                request.extend([0, 1, 1, 1, self.deltas as u8]);
                ws.send(Message::binary(request))
                    .map_err(io::Error::other)?;
                let mut pending = 0;
                loop {
                    let data = receive(&mut ws)?;
                    metrics.bytes += data.len() as u64;
                    terminal = true;
                    if let Some(frame) = Frame::parse_optional(&data)? {
                        if frame.block.0 != next
                            || frame.lib.0 < next
                            || frame.timestamp.is_none()
                            || self.deltas && frame.delta_bytes.is_none()
                            || last.is_some_and(|id| frame.previous != Some((next - 1, &id[..])))
                        {
                            return Err(io::Error::other("Discontinuous or incomplete SHIP frame"));
                        }
                        last = Some(frame.block.1.try_into().unwrap());
                        metrics.lag = frame.head.0.saturating_sub(next);
                        metrics.elapsed = began.elapsed();
                        consume(frame, &metrics)?;
                        metrics.blocks += 1;
                        next += 1;
                        failures = 0;
                        if next == end {
                            return Ok(());
                        }
                    }
                    terminal = false;
                    pending += 1;
                    if pending == self.ack_batch {
                        let mut ack = vec![2];
                        ack.extend(pending.to_le_bytes());
                        ws.send(Message::binary(ack)).map_err(io::Error::other)?;
                        pending = 0;
                    }
                }
            })();
            match attempt {
                Ok(()) => {
                    metrics.elapsed = began.elapsed();
                    return Ok(metrics);
                }
                Err(e) if terminal || failures >= self.retries => return Err(e),
                Err(_) => {
                    failures += 1;
                    metrics.reconnects += 1;
                    endpoint = (endpoint + 1) % self.endpoints.len();
                    std::thread::sleep(self.retry_delay);
                }
            }
        }
    }
}
fn receive(ws: &mut Socket) -> Result<tungstenite::Bytes> {
    loop {
        match ws.read().map_err(io::Error::other)? {
            Message::Ping(_) => ws.flush().map_err(io::Error::other)?,
            Message::Pong(_) => (),
            Message::Close(_) => return Err(io::Error::other("SHIP disconnected")),
            data => return Ok(data.into_data()),
        }
    }
}
