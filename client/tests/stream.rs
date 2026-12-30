//! Local SHIP peer. No public endpoint, credentials or captured blocks required.
use antelope_ship_client::Client;
use serde_json::json;
use std::{
    io,
    net::{TcpListener, TcpStream},
    thread,
    time::Duration,
};
use tungstenite::{Message, WebSocket};

type Peer = WebSocket<TcpStream>;

fn hello() -> String {
    let structs: Vec<_> = include_str!("../../core/src/v0.txt")
        .lines()
        .map(|line| {
            let mut words = line.split_whitespace();
            let name = words.next().unwrap();
            let fields: Vec<_> = words
                .map(|word| {
                    let (name, ty) = word.split_once(':').unwrap();
                    json!({"name": name, "type": ty})
                })
                .collect();
            json!({"name":name,"fields":fields})
        })
        .collect();
    let variants: Vec<_> = [
        "request get_status_request_v0 get_blocks_request_v0 get_blocks_ack_request_v0",
        "result get_status_result_v0 get_blocks_result_v0",
        "action_trace action_trace_v0 action_trace_v1",
        "action_receipt action_receipt_v0",
        "transaction_trace transaction_trace_v0",
        "partial_transaction partial_transaction_v0",
        "table_delta table_delta_v0",
        "contract_row contract_row_v0",
    ]
    .iter()
    .map(|line| {
        let mut words = line.split_whitespace();
        json!({"name":words.next().unwrap(),"types":words.collect::<Vec<_>>()})
    })
    .collect();
    json!({"structs":structs,"variants":variants}).to_string()
}

fn position(data: &mut Vec<u8>, n: u32) {
    data.extend(n.to_le_bytes());
    data.extend([n as u8; 32]);
}

fn block(n: u32) -> Vec<u8> {
    let mut data = vec![1];
    position(&mut data, 20);
    position(&mut data, 19);
    data.push(1);
    position(&mut data, n);
    data.push(1);
    position(&mut data, n - 1);
    // Signed block slot, an empty trace vector, no deltas.
    data.extend([1, 4, 1, 0, 0, 0, 1, 1, 0, 0]);
    data
}

fn peer(
    chain: u8,
    serve: impl FnOnce(&mut Peer) + Send + 'static,
) -> (String, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("ws://{}", listener.local_addr().unwrap());
    let handle = thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        stream
            .set_write_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut ws = tungstenite::accept(stream).unwrap();
        ws.send(Message::text(hello())).unwrap();
        assert_eq!(ws.read().unwrap(), Message::binary(vec![0]));
        let mut status = vec![0];
        position(&mut status, 20);
        position(&mut status, 19);
        for n in [1u32, 21, 1, 21] {
            status.extend(n.to_le_bytes());
        }
        status.extend([chain; 32]);
        ws.send(Message::binary(status)).unwrap();
        serve(&mut ws);
    });
    (url, handle)
}

fn request(ws: &mut Peer, start: u32, window: u32, deltas: bool) {
    let mut expected = vec![1];
    for n in [start, 12, window] {
        expected.extend(n.to_le_bytes());
    }
    expected.extend([0, 1, 1, 1, deltas as u8]);
    assert_eq!(ws.read().unwrap(), Message::binary(expected));
}

fn client(url: String) -> Client {
    let mut c = Client::new(url);
    c.timeout = Duration::from_secs(5);
    c.retry_delay = Duration::ZERO;
    c.retries = 1;
    c
}

#[test]
fn heartbeat_consumes_credit_without_advancing() {
    let (url, server) = peer(1, |ws| {
        request(ws, 10, 2, false);
        let mut heartbeat = vec![1];
        position(&mut heartbeat, 20);
        position(&mut heartbeat, 19);
        heartbeat.extend([0; 5]);
        ws.send(Message::binary(heartbeat)).unwrap();
        ws.send(Message::binary(block(10))).unwrap();
        assert_eq!(ws.read().unwrap(), Message::binary(vec![2, 2, 0, 0, 0]));
        ws.send(Message::binary(block(11))).unwrap();
    });
    let mut c = client(url);
    c.ack_batch = 2;
    c.window = 2;
    let mut seen = Vec::new();
    let m = c
        .stream(10, 12, Some([9; 32]), |f, _| {
            seen.push(f.block.0);
            Ok(())
        })
        .unwrap();
    server.join().unwrap();
    assert_eq!(seen, [10, 11]);
    assert_eq!((m.blocks, m.reconnects, m.lag), (2, 0, 9));
    assert_eq!(m.bytes, 78 + 2 * block(10).len() as u64);
}

fn disconnect(ws: &mut Peer) {
    request(ws, 10, 1, false);
    ws.send(Message::binary(block(10))).unwrap();
    assert_eq!(ws.read().unwrap(), Message::binary(vec![2, 1, 0, 0, 0]));
    ws.close(None).unwrap();
}

#[test]
fn failover_resumes_after_last_successful_callback() {
    let (first, a) = peer(1, disconnect);
    let (second, b) = peer(1, |ws| {
        request(ws, 11, 1, false);
        ws.send(Message::binary(block(11))).unwrap();
    });
    let mut c = client(first);
    c.endpoints.push(second);
    let mut seen = Vec::new();
    let m = c
        .stream(10, 12, None, |f, _| {
            seen.push(f.block.0);
            Ok(())
        })
        .unwrap();
    a.join().unwrap();
    b.join().unwrap();
    assert_eq!(seen, [10, 11]);
    assert_eq!((m.blocks, m.reconnects), (2, 1));
}

#[test]
fn failover_rejects_chain_change() {
    let (first, a) = peer(1, disconnect);
    let (second, b) = peer(2, |_| {});
    let mut c = client(first);
    c.endpoints.push(second);
    let err = c
        .stream(10, 12, None, |f, _| {
            assert_eq!(f.block.0, 10);
            Ok(())
        })
        .unwrap_err();
    a.join().unwrap();
    b.join().unwrap();
    assert!(err.to_string().contains("chain ID"));
}

#[test]
fn failover_checks_last_delivered_id() {
    let (first, a) = peer(1, disconnect);
    let (second, b) = peer(1, |ws| {
        request(ws, 11, 1, false);
        let mut fork = block(11);
        fork[115] ^= 1; // first byte of the previous block ID
        ws.send(Message::binary(fork)).unwrap();
    });
    let mut c = client(first);
    c.endpoints.push(second);
    let err = c
        .stream(10, 12, None, |f, _| {
            assert_eq!(f.block.0, 10);
            Ok(())
        })
        .unwrap_err();
    a.join().unwrap();
    b.join().unwrap();
    assert!(err.to_string().contains("Discontinuous"));
}

#[test]
fn rejects_wrong_checkpoint_and_missing_requested_deltas() {
    for deltas in [false, true] {
        let (url, server) = peer(1, move |ws| {
            request(ws, 10, 1, deltas);
            ws.send(Message::binary(block(10))).unwrap();
        });
        let mut c = client(url);
        c.deltas = deltas;
        let previous = if deltas { None } else { Some([8; 32]) };
        let err = c
            .stream(10, 12, previous, |_, _| panic!("invalid block delivered"))
            .unwrap_err();
        server.join().unwrap();
        assert!(err.to_string().contains("Discontinuous"));
    }
}

#[test]
fn malformed_heartbeat_stops_delivery() {
    let (url, server) = peer(1, |ws| {
        request(ws, 10, 1, false);
        let mut data = vec![0; 78];
        data[0] = 1;
        data[77] = 1; // Claims a delta payload without a block.
        ws.send(Message::binary(data)).unwrap();
    });
    let err = client(url)
        .stream(10, 12, None, |_, _| panic!("malformed frame delivered"))
        .unwrap_err();
    server.join().unwrap();
    assert_eq!(err.kind(), io::ErrorKind::InvalidData);
}

#[test]
fn consumer_errors_are_terminal() {
    let (url, server) = peer(1, |ws| {
        request(ws, 10, 1, false);
        ws.send(Message::binary(block(10))).unwrap();
    });
    let err = client(url)
        .stream(10, 12, None, |_, _| Err(io::Error::other("commit failed")))
        .unwrap_err();
    server.join().unwrap();
    assert_eq!(err.to_string(), "commit failed");
}

#[test]
fn invalid_options_fail_before_connecting() {
    let mut c = client("invalid".into());
    for (start, end, ack) in [(0, 1, 1), (10, 10, 1), (10, 12, 0), (10, 12, 2)] {
        c.ack_batch = ack;
        let err = c.stream(start, end, None, |_, _| Ok(())).unwrap_err();
        assert!(err.to_string().contains("Invalid range"));
    }
}
