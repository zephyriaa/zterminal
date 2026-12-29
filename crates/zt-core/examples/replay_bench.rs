//! Release-mode throughput benchmark for `EventRecorder` + `EventReplayCursor`.
//!
//! Fails with a non-zero exit code if sustained throughput drops below
//! `25,000 events/s` or if any event is dropped.

use std::time::{Instant, SystemTime, UNIX_EPOCH};

use zt_core::event_journal::{EventRecorder, RecordOutcome, DEFAULT_HOT_QUEUE_BYTES};
use zt_core::order_book::VenueBookRules;
use zt_core::replay::EventReplayCursor;
use zt_protocol::{
    AggressorSide, DataStatus, DepthDeltaEvent, DepthSnapshotEvent, Environment, EventHeader,
    NormalizedEvent, PriceLevel, Provider, TradeEvent,
};
use zt_storage::SegmentStore;

const TOTAL_EVENTS: usize = 100_000;
const MIN_EVENTS_PER_SEC: f64 = 25_000.0;

fn main() {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("zt_replay_bench_{}_{nanos}", std::process::id()));
    std::fs::create_dir_all(&dir).expect("create temp dir");

    let base_ts = 1_700_000_000_000_000_000_u64;
    let mut events = Vec::with_capacity(TOTAL_EVENTS);
    events.push(NormalizedEvent::DepthSnapshot(DepthSnapshotEvent {
        header: EventHeader::new(1, 1, base_ts, Provider::Binance, Environment::Simulation, DataStatus::Live),
        symbol_id: 1,
        timestamp_ns: base_ts,
        available_at_ns: base_ts,
        connection_epoch: 1,
        last_update_id: 1,
        checksum: None,
        bids: vec![PriceLevel { price_ticks: 949_990, quantity: 500 }],
        asks: vec![PriceLevel { price_ticks: 950_010, quantity: 500 }],
    }));
    for i in 1..TOTAL_EVENTS {
        let seq = (i + 1) as u64;
        let ts = base_ts + (i as u64) * 10_000;
        if i % 2 == 0 {
            events.push(NormalizedEvent::DepthDelta(DepthDeltaEvent {
                header: EventHeader::new(1, seq, ts, Provider::Binance, Environment::Simulation, DataStatus::Live),
                symbol_id: 1,
                timestamp_ns: ts,
                available_at_ns: ts,
                connection_epoch: 1,
                first_update_id: seq,
                final_update_id: seq,
                previous_update_id: Some(seq - 1),
                checksum: None,
                bids: vec![PriceLevel {
                    price_ticks: 949_990 - (i % 5) as i64,
                    quantity: 100 + (i % 200) as i64,
                }],
                asks: vec![],
            }));
        } else {
            events.push(NormalizedEvent::Trade(TradeEvent {
                header: EventHeader::new(1, seq, ts, Provider::Binance, Environment::Simulation, DataStatus::Live),
                symbol_id: 1,
                timestamp_ns: ts,
                price_ticks: 950_000 + ((i % 7) as i64 - 3),
                quantity: 1 + (i % 50) as i64,
                aggressor_side: if i % 4 == 1 {
                    AggressorSide::Buy
                } else {
                    AggressorSide::Sell
                },
            }));
        }
    }

    let store = SegmentStore::open(&dir).expect("open segment store");
    let mut recorder = EventRecorder::new(
        store,
        1,
        1_000_000_000,
        Provider::Binance,
        100,
        1_000,
        DEFAULT_HOT_QUEUE_BYTES,
        256 * 1024 * 1024,
    );

    let rec_start = Instant::now();
    for event in &events {
        let outcome = recorder.record(event.clone());
        assert!(matches!(outcome, RecordOutcome::Recorded { .. }), "unexpected overload");
    }
    recorder.flush_segment().expect("flush segment");
    let rec_elapsed = rec_start.elapsed().as_secs_f64();
    let rec_rate = TOTAL_EVENTS as f64 / rec_elapsed;

    let mut cursor = EventReplayCursor::new(
        VenueBookRules::Binance,
        5_000_000_000,
        50,
        4_096,
        events,
        false,
    );
    let rep_start = Instant::now();
    while cursor.step().is_some() {}
    let rep_elapsed = rep_start.elapsed().as_secs_f64();
    let rep_rate = TOTAL_EVENTS as f64 / rep_elapsed;

    let seek_start = Instant::now();
    let _ = cursor.seek(50_000);
    let _ = cursor.seek(12_345);
    let _ = cursor.seek(99_999);
    let seek_ms = seek_start.elapsed().as_secs_f64() * 1_000.0 / 3.0;

    let stats = recorder.stats();
    println!(
        "replay_bench: events={TOTAL_EVENTS} record={rec_rate:.0} events/s replay={rep_rate:.0} events/s avg_seek={seek_ms:.2} ms dropped={}",
        stats.dropped_events
    );

    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(stats.dropped_events, 0, "dropped events must be 0");
    assert!(
        rec_rate >= MIN_EVENTS_PER_SEC && rep_rate >= MIN_EVENTS_PER_SEC,
        "throughput below 25k events/s target (record={rec_rate:.0}, replay={rep_rate:.0})"
    );
}
