//! Integration tests for canonical event journal encoding, retention, and bundles.

use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use zt_core::event_journal::{
    decode_event, encode_event, export_event_bundle, import_event_bundle, EventRecorder,
    EventSessionManifest, JournalError, RecordOutcome,
};
use zt_protocol::{
    AggressorSide, DataStatus, DepthDeltaEvent, DepthSnapshotEvent, Environment, EventHeader,
    GapEvent, GapReason, NormalizedEvent, PriceLevel, Provider, TradeEvent,
};
use zt_storage::{SegmentKey, SegmentStore};

fn temp_dir(label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("zt_ev_{label}_{}_{nanos}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn sample_events() -> Vec<NormalizedEvent> {
    vec![
        NormalizedEvent::Trade(TradeEvent {
            header: EventHeader::new(7, 1, 1000, Provider::Binance, Environment::Live, DataStatus::Live),
            symbol_id: 42,
            timestamp_ns: 995,
            price_ticks: 950_000,
            quantity: 125,
            aggressor_side: AggressorSide::Buy,
        }),
        NormalizedEvent::DepthSnapshot(DepthSnapshotEvent {
            header: EventHeader::new(7, 2, 1010, Provider::GateIo, Environment::Simulation, DataStatus::Live),
            symbol_id: 42,
            timestamp_ns: 1005,
            available_at_ns: 1010,
            connection_epoch: 3,
            last_update_id: 200,
            checksum: Some(-123456),
            bids: vec![PriceLevel { price_ticks: 949_900, quantity: 500 }],
            asks: vec![PriceLevel { price_ticks: 950_100, quantity: 300 }],
        }),
        NormalizedEvent::DepthDelta(DepthDeltaEvent {
            header: EventHeader::new(7, 3, 1020, Provider::Okx, Environment::Paper, DataStatus::Stale),
            symbol_id: 42,
            timestamp_ns: 1015,
            available_at_ns: 1020,
            connection_epoch: 3,
            first_update_id: 201,
            final_update_id: 205,
            previous_update_id: Some(200),
            checksum: Some(789),
            bids: vec![PriceLevel { price_ticks: 949_900, quantity: 0 }],
            asks: vec![PriceLevel { price_ticks: 950_200, quantity: 100 }],
        }),
        NormalizedEvent::Gap(GapEvent {
            header: EventHeader::new(7, 4, 1030, Provider::Bybit, Environment::Live, DataStatus::Gap),
            symbol_id: 42,
            timestamp_ns: 1025,
            available_at_ns: 1030,
            connection_epoch: 3,
            expected_sequence: 206,
            observed_sequence: 210,
            reason: GapReason::SequenceGap,
        }),
    ]
}

#[test]
fn encodes_and_decodes_all_four_normalized_event_variants() {
    for event in sample_events() {
        let mut encoded = Vec::new();
        encode_event(&event, &mut encoded).unwrap();
        let (decoded, consumed) = decode_event(&encoded).unwrap();
        assert_eq!(consumed, encoded.len());
        assert_eq!(decoded, event);
    }
}

#[test]
fn bundle_round_trip_and_single_bit_corruption_detection() {
    let events = sample_events();
    let manifest = EventSessionManifest::from_events(Provider::Binance, 42, 100, 1_000, 0, false, &events);
    assert_eq!(manifest.event_count, 4);
    assert_eq!(manifest.gap_count, 1);
    assert!(!manifest.replay_certified);

    let mut bundle = export_event_bundle(&manifest, &events).unwrap();
    let imported = import_event_bundle(&bundle).unwrap();
    assert_eq!(imported.manifest, manifest);
    assert_eq!(imported.events, events);

    // Flip one bit in the middle of the bundle payload.
    let mid = bundle.len() / 2;
    bundle[mid] ^= 0x01;
    assert_eq!(import_event_bundle(&bundle), Err(JournalError::CorruptBundle));
}

#[test]
fn recorder_marks_overload_incomplete_and_withholds_certification() {
    let dir = temp_dir("overload");
    let store = SegmentStore::open(&dir).unwrap();
    let mut recorder = EventRecorder::new(store, 42, 1_000_000_000, Provider::Binance, 100, 1_000, 128, 64 * 1024);

    let events = sample_events();
    assert!(matches!(recorder.record(events[0].clone()), RecordOutcome::Recorded { .. }));
    let mut overloaded = false;
    for _ in 0..10 {
        if matches!(recorder.record(events[1].clone()), RecordOutcome::Overloaded { .. }) {
            overloaded = true;
        }
    }
    assert!(overloaded);
    let stats = recorder.stats();
    assert!(stats.dropped_events > 0);
    assert!(stats.incomplete);
    assert!(!stats.replay_certified);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn rolling_disk_retention_evicts_oldest_segments_within_budget() {
    let dir = temp_dir("retention");
    let store = SegmentStore::open(&dir).unwrap();
    let sample = &sample_events()[0];
    let mut single_bytes = Vec::new();
    encode_event(sample, &mut single_bytes).unwrap();
    // Allow roughly 2 flushed segments to stay on disk (each segment carries a small header).
    let disk_budget = (single_bytes.len() as u64 + 64) * 2;
    let mut recorder = EventRecorder::new(
        store.clone(),
        42,
        1_000_000_000,
        Provider::Binance,
        100,
        1_000,
        64 * 1024,
        disk_budget,
    );

    let mut flushed_keys: Vec<SegmentKey> = Vec::new();
    for i in 0..5_u64 {
        let mut ev = match sample.clone() {
            NormalizedEvent::Trade(t) => t,
            _ => unreachable!(),
        };
        ev.header.sequence = i + 1;
        ev.header.received_at_ns = 1_000 + i * 1_000_000_000;
        ev.timestamp_ns = 1_000 + i * 1_000_000_000;
        assert!(matches!(recorder.record(NormalizedEvent::Trade(ev)), RecordOutcome::Recorded { .. }));
        let info = recorder.flush_segment().unwrap().expect("segment flushed");
        flushed_keys.push(info.key);
    }

    let stats = recorder.stats();
    assert!(stats.retained_disk_bytes <= disk_budget);
    assert!(stats.flushed_segments == 5);
    assert!(store.read(flushed_keys[0]).is_err(), "oldest segment must be evicted");
    assert!(store.read(flushed_keys[4]).is_ok(), "newest segment must remain readable");

    let _ = std::fs::remove_dir_all(&dir);
}
