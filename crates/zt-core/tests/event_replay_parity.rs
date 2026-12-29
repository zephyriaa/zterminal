//! Acceptance tests for deterministic event replay cursor, 100 seeded checkpoints,
//! two-venue normalized parity, and the head-to-head gap-and-export demo.

use zt_core::event_journal::{
    export_event_bundle, import_event_bundle, EventSessionManifest,
};
use zt_core::order_book::VenueBookRules;
use zt_core::replay::{EventReplayCursor, ReplayFrameView, ReplayIntegrity};
use zt_protocol::{
    AggressorSide, DataStatus, DepthDeltaEvent, DepthSnapshotEvent, Environment, EventHeader,
    GapEvent, GapReason, NormalizedEvent, PriceLevel, Provider, TradeEvent,
};

struct Lcg(u64);
impl Lcg {
    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        self.0
    }
    fn next_usize(&mut self, upper: usize) -> usize {
        (self.next_u64() as usize) % upper
    }
}

fn build_btc_session(provider: Provider, seq_offset: u64, include_gap: bool) -> Vec<NormalizedEvent> {
    let mut events = Vec::with_capacity(2_505);
    let mut rng = Lcg(0x5EED_CAFE_1234_5678);
    let base_ts = 1_700_000_000_000_000_000_u64;
    let mut epoch = 1_u32;
    let mut seq = seq_offset + 1;
    let mut mid_ticks = 950_000_i64;

    // Initial authoritative snapshot.
    events.push(NormalizedEvent::DepthSnapshot(DepthSnapshotEvent {
        header: EventHeader::new(1, seq, base_ts, provider, Environment::Simulation, DataStatus::Live),
        symbol_id: 1,
        timestamp_ns: base_ts,
        available_at_ns: base_ts,
        connection_epoch: epoch,
        last_update_id: seq,
        checksum: None,
        bids: vec![
            PriceLevel { price_ticks: mid_ticks - 10, quantity: 500 },
            PriceLevel { price_ticks: mid_ticks - 20, quantity: 400 },
        ],
        asks: vec![
            PriceLevel { price_ticks: mid_ticks + 10, quantity: 450 },
            PriceLevel { price_ticks: mid_ticks + 20, quantity: 350 },
        ],
    }));

    for i in 1..2_500_usize {
        let ts = base_ts + (i as u64) * 50_000_000;
        if include_gap && i == 1_100 {
            let expected = seq + 1;
            let observed = seq + 10;
            events.push(NormalizedEvent::Gap(GapEvent {
                header: EventHeader::new(1, observed, ts, provider, Environment::Simulation, DataStatus::Gap),
                symbol_id: 1,
                timestamp_ns: ts,
                available_at_ns: ts,
                connection_epoch: epoch,
                expected_sequence: expected,
                observed_sequence: observed,
                reason: GapReason::SequenceGap,
            }));
            seq = observed;
            continue;
        }
        if include_gap && i == 1_120 {
            epoch += 1;
            seq += 1;
            events.push(NormalizedEvent::DepthSnapshot(DepthSnapshotEvent {
                header: EventHeader::new(1, seq, ts, provider, Environment::Simulation, DataStatus::Live),
                symbol_id: 1,
                timestamp_ns: ts,
                available_at_ns: ts,
                connection_epoch: epoch,
                last_update_id: seq,
                checksum: None,
                bids: vec![
                    PriceLevel { price_ticks: mid_ticks - 10, quantity: 600 },
                    PriceLevel { price_ticks: mid_ticks - 20, quantity: 450 },
                ],
                asks: vec![
                    PriceLevel { price_ticks: mid_ticks + 10, quantity: 550 },
                    PriceLevel { price_ticks: mid_ticks + 20, quantity: 400 },
                ],
            }));
            continue;
        }

        if i % 3 == 0 {
            let prev = seq;
            seq += 1;
            let delta_qty = 100 + (rng.next_u64() % 400) as i64;
            let side_bid = rng.next_u64() % 2 == 0;
            let (bids, asks) = if side_bid {
                (vec![PriceLevel { price_ticks: mid_ticks - 10, quantity: delta_qty }], vec![])
            } else {
                (vec![], vec![PriceLevel { price_ticks: mid_ticks + 10, quantity: delta_qty }])
            };
            events.push(NormalizedEvent::DepthDelta(DepthDeltaEvent {
                header: EventHeader::new(1, seq, ts, provider, Environment::Simulation, DataStatus::Live),
                symbol_id: 1,
                timestamp_ns: ts,
                available_at_ns: ts,
                connection_epoch: epoch,
                first_update_id: prev + 1,
                final_update_id: seq,
                previous_update_id: Some(prev),
                checksum: None,
                bids,
                asks,
            }));
        } else {
            seq += 1;
            let step = (rng.next_u64() % 3) as i64 - 1;
            mid_ticks = (mid_ticks + step).clamp(949_950, 950_050);
            let qty = 10 + (rng.next_u64() % 200) as i64;
            let aggressor_side = if rng.next_u64() % 2 == 0 {
                AggressorSide::Buy
            } else {
                AggressorSide::Sell
            };
            events.push(NormalizedEvent::Trade(TradeEvent {
                header: EventHeader::new(1, seq, ts, provider, Environment::Simulation, DataStatus::Live),
                symbol_id: 1,
                timestamp_ns: ts,
                price_ticks: mid_ticks,
                quantity: qty,
                aggressor_side,
            }));
        }
    }
    events
}

#[test]
fn seek_and_sequential_playback_agree_at_100_seeded_checkpoints() {
    let events = build_btc_session(Provider::Binance, 100, true);
    let total = events.len();
    let mut seq_cursor = EventReplayCursor::new(
        VenueBookRules::Binance,
        5_000_000_000,
        25,
        256,
        events.clone(),
        false,
    );

    let mut rng = Lcg(0xDEAD_BEEF_2026_1229);
    let mut checkpoint_indices: Vec<usize> = (0..100).map(|i| {
        if i == 0 { 0 }
        else if i == 1 { 1_101 } // immediately after gap
        else if i == 2 { 1_121 } // immediately after recovery snapshot
        else if i == 3 { total } // exact end
        else { rng.next_usize(total + 1) }
    }).collect();
    checkpoint_indices.sort_unstable();
    checkpoint_indices.dedup();
    while checkpoint_indices.len() < 100 {
        let candidate = rng.next_usize(total + 1);
        if !checkpoint_indices.contains(&candidate) {
            checkpoint_indices.push(candidate);
        }
    }
    checkpoint_indices.sort_unstable();

    let mut recorded: Vec<(usize, ReplayFrameView, u64)> = Vec::with_capacity(100);
    let mut next_cp = 0;
    for step in 0..=total {
        if step > 0 {
            assert!(seq_cursor.step().is_some());
        }
        if next_cp < checkpoint_indices.len() && checkpoint_indices[next_cp] == step {
            let view = seq_cursor.view();
            let digest = view.state_digest();
            recorded.push((step, view, digest));
            next_cp += 1;
        }
    }
    assert_eq!(recorded.len(), 100);

    // Shuffle indices using seeded Fisher-Yates so seeks jump forward and backward across the gap.
    let mut order: Vec<usize> = (0..100).collect();
    for i in (1..order.len()).rev() {
        let j = rng.next_usize(i + 1);
        order.swap(i, j);
    }

    let mut seek_cursor = EventReplayCursor::new(
        VenueBookRules::Binance,
        5_000_000_000,
        25,
        256,
        events,
        false,
    );
    for idx in order {
        let (event_index, ref expected_view, expected_digest) = recorded[idx];
        let actual_view = seek_cursor.seek(event_index);
        assert_eq!(actual_view.state_digest(), expected_digest, "digest mismatch at checkpoint {event_index}");
        assert_eq!(&actual_view, expected_view, "view mismatch at checkpoint {event_index}");
    }
}

#[test]
fn two_venue_fixtures_produce_byte_identical_normalized_replay_state() {
    let binance_events = build_btc_session(Provider::Binance, 100, false);
    let gate_events = build_btc_session(Provider::GateIo, 9_000, false);

    let bin_manifest = EventSessionManifest::from_events(Provider::Binance, 1, 100, 1_000, 0, false, &binance_events);
    let gate_manifest = EventSessionManifest::from_events(Provider::GateIo, 1, 100, 1_000, 0, false, &gate_events);

    let bin_bundle = export_event_bundle(&bin_manifest, &binance_events).unwrap();
    let gate_bundle = export_event_bundle(&gate_manifest, &gate_events).unwrap();

    let bin_imported = import_event_bundle(&bin_bundle).unwrap();
    let gate_imported = import_event_bundle(&gate_bundle).unwrap();

    let mut c_bin = EventReplayCursor::new(VenueBookRules::Binance, 5_000_000_000, 25, 256, bin_imported.events, bin_imported.manifest.incomplete);
    let mut c_gate = EventReplayCursor::new(VenueBookRules::GateIo, 5_000_000_000, 25, 256, gate_imported.events, gate_imported.manifest.incomplete);

    for step in (0..=2_500).step_by(125) {
        let v_bin = c_bin.seek(step);
        let v_gate = c_gate.seek(step);
        assert_eq!(v_bin.state_digest(), v_gate.state_digest(), "cross-venue digest mismatch at step {step}");
        assert_eq!(v_bin.book.bids, v_gate.book.bids);
        assert_eq!(v_bin.book.asks, v_gate.book.asks);
        match (v_bin.active_bar, v_gate.active_bar) {
            (Some(b), Some(g)) => {
                assert_eq!(b.symbol_id, g.symbol_id);
                assert_eq!(b.open_time_ns, g.open_time_ns);
                assert_eq!(b.interval_ns, g.interval_ns);
                assert_eq!(b.open_ticks, g.open_ticks);
                assert_eq!(b.high_ticks, g.high_ticks);
                assert_eq!(b.low_ticks, g.low_ticks);
                assert_eq!(b.close_ticks, g.close_ticks);
                assert_eq!(b.volume, g.volume);
                assert_eq!(b.data_status, g.data_status);
            }
            (None, None) => {}
            other => panic!("active_bar mismatch at step {step}: {other:?}"),
        }
        assert_eq!(v_bin.footprint, v_gate.footprint);
        assert_eq!(v_bin.recent_tape.len(), v_gate.recent_tape.len());
    }
}

#[test]
fn head_to_head_demo_forced_gap_and_portable_bundle_replay_parity() {
    let events = build_btc_session(Provider::Binance, 50, true);
    let manifest = EventSessionManifest::from_events(Provider::Binance, 1, 100, 1_000, 0, false, &events);
    assert_eq!(manifest.gap_count, 1);
    assert!(!manifest.replay_certified);

    let bundle = export_event_bundle(&manifest, &events).unwrap();
    let imported = import_event_bundle(&bundle).unwrap();

    let mut orig = EventReplayCursor::new(VenueBookRules::Binance, 5_000_000_000, 25, 256, events, false);
    let mut copy = EventReplayCursor::new(VenueBookRules::Binance, 5_000_000_000, 25, 256, imported.events, imported.manifest.incomplete);

    // At event 1_101 (right after forced gap): integrity must be Gap and DOM must be empty.
    let at_gap = orig.seek(1_101);
    assert_eq!(at_gap.integrity, ReplayIntegrity::Gap);
    assert!(at_gap.gap_count >= 1);
    assert!(at_gap.book.bids.is_empty());
    assert!(at_gap.book.asks.is_empty());
    assert!(at_gap.footprint.is_some());
    assert!(!at_gap.recent_tape.is_empty());

    // After recovery snapshot (event 1_121): DOM is repopulated and matches imported session exactly.
    let after_recovery_orig = orig.seek(1_121);
    let after_recovery_copy = copy.seek(1_121);
    assert!(!after_recovery_orig.book.bids.is_empty());
    assert_eq!(after_recovery_orig.state_digest(), after_recovery_copy.state_digest());
    assert_eq!(after_recovery_orig, after_recovery_copy);
}
