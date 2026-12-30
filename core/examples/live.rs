use antelope_ship::client::Client;
use std::io::Result;
fn main() -> Result<()> {
    let mut client = Client::new(
        std::env::args()
            .nth(1)
            .expect("Provide a SHIP WebSocket URL"),
    );
    client.window = 8;
    client.ack_batch = 4;
    client.deltas = true;
    let status = client.status()?;
    client.chain_id = status.chain_id;
    let end = status.lib.0 + 1;
    let mut rows = 0;
    let mut actions = 0;
    let metrics = client.stream(end - 16, end, None, |frame, _| {
        frame.visit_actions(|_, event| {
            if matches!(event, antelope_ship::Event::Action(_)) {
                actions += 1;
            }
            Ok(())
        })?;
        frame.visit_deltas(|table, _, bytes| {
            if table == "contract_row" {
                antelope_ship::ContractRow::parse(bytes)?;
                rows += 1;
            }
            Ok(())
        })
    })?;
    println!("{metrics:?}, {actions} actions, {rows} contract rows");
    Ok(())
}
