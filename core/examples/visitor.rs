// JSON projection for the independent visitor parity test. One hex frame per line.
use antelope_ship::{Event, Frame};
use serde_json::json;
use std::hint::black_box;
use std::io::{self, BufRead};
use std::time::Instant;

fn measure(frames: &[Vec<u8>]) -> io::Result<()> {
    let mut samples = Vec::new();
    let mut actions = 0;
    for round in 0..11 {
        let start = Instant::now();
        for _ in 0..20 {
            actions = 0;
            for bytes in frames {
                Frame::parse(bytes)?.visit_actions(|id, event| {
                    match event {
                        Event::Action(a) => {
                            black_box((
                                a.account,
                                a.name,
                                a.ordinal,
                                a.parent,
                                a.authorization,
                                a.data,
                            ));
                            actions += 1;
                        }
                        Event::EndTransaction => {
                            black_box(id);
                        }
                    }
                    Ok(())
                })?;
            }
            black_box(actions);
        }
        if round > 0 {
            samples.push(start.elapsed().as_secs_f64() * 1000.0 / 20.0);
        }
    }
    println!(
        "{}",
        json!({"blocks":frames.len(),"actions":actions,"ms_per_pass":samples})
    );
    Ok(())
}

fn main() -> io::Result<()> {
    if std::env::args().nth(1).as_deref() == Some("--bench") {
        let frames = io::stdin()
            .lock()
            .lines()
            .map(|line| hex::decode(line?).map_err(io::Error::other))
            .collect::<io::Result<Vec<_>>>()?;
        return measure(&frames);
    }
    for line in io::stdin().lock().lines() {
        let bytes = hex::decode(line?).map_err(io::Error::other)?;
        let frame = Frame::parse(&bytes)?;
        let mut events = Vec::new();
        frame.visit_actions(|id, event| {
            let tx = hex::encode(id);
            events.push(match event {
                Event::EndTransaction => json!([tx]),
                Event::Action(a) => {
                    let auth: Vec<_> = a
                        .authorizations()
                        .map(|p| [p.actor.to_string(), p.permission.to_string()])
                        .collect();
                    json!([
                        tx,
                        a.ordinal,
                        a.parent,
                        a.receiver.to_string(),
                        a.account.to_string(),
                        a.name.to_string(),
                        a.sequence.map(|v| v.to_string()),
                        auth,
                        hex::encode(a.data)
                    ])
                }
            });
            Ok(())
        })?;
        println!(
            "{}",
            json!([
                frame.block.0,
                hex::encode(frame.block.1),
                frame.timestamp,
                events
            ])
        );
    }
    Ok(())
}
