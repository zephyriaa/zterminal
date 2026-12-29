//! Integration tests for deterministic L2 order-book synchronization and OKX CRC32.

use zt_core::order_book::{
    okx_book_checksum, BookSyncState, BookTransition, OrderBookStateMachine, VenueBookRules,
    MAX_BUFFERED_DELTAS,
};
use zt_protocol::{
    DataStatus, DepthDeltaEvent, DepthSnapshotEvent, Environment, EventHeader, GapReason,
    PriceLevel, Provider,
};

fn header(provider: Provider, seq: u64, ts_ns: u64) -> EventHeader {
    EventHeader::new(1, seq, ts_ns, provider, Environment::Simulation, DataStatus::Live)
}

fn lvl(price_ticks: i64, quantity: i64) -> PriceLevel {
    PriceLevel {
        price_ticks,
        quantity,
    }
}

fn snap(
    provider: Provider,
    epoch: u32,
    last_update_id: u64,
    bids: Vec<PriceLevel>,
    asks: Vec<PriceLevel>,
) -> DepthSnapshotEvent {
    DepthSnapshotEvent {
        header: header(provider, last_update_id, 1_000),
        symbol_id: 1,
        timestamp_ns: 1_000,
        available_at_ns: 1_000,
        connection_epoch: epoch,
        last_update_id,
        checksum: None,
        bids,
        asks,
    }
}

fn delta(
    provider: Provider,
    epoch: u32,
    u_first: u64,
    u_last: u64,
    pu: Option<u64>,
    bids: Vec<PriceLevel>,
    asks: Vec<PriceLevel>,
) -> DepthDeltaEvent {
    DepthDeltaEvent {
        header: header(provider, u_last, 1_100),
        symbol_id: 1,
        timestamp_ns: 1_100,
        available_at_ns: 1_100,
        connection_epoch: epoch,
        first_update_id: u_first,
        final_update_id: u_last,
        previous_update_id: pu,
        checksum: None,
        bids,
        asks,
    }
}

#[test]
fn binance_buffers_deltas_bridges_snapshot_drops_stale_and_detects_pu_gap() {
    let mut book = OrderBookStateMachine::new(VenueBookRules::Binance, 10);

    // Pre-snapshot deltas buffered until snapshot arrives.
    assert!(matches!(
        book.apply_delta(&delta(Provider::Binance, 1, 95, 99, None, vec![lvl(99, 5)], vec![])),
        BookTransition::Buffered
    ));
    assert!(matches!(
        book.apply_delta(&delta(Provider::Binance, 1, 100, 102, None, vec![lvl(100, 7)], vec![])),
        BookTransition::Buffered
    ));
    assert!(matches!(
        book.apply_delta(&delta(Provider::Binance, 1, 103, 104, Some(102), vec![], vec![lvl(101, 4)])),
        BookTransition::Buffered
    ));

    let transition = book.apply_snapshot(&snap(
        Provider::Binance,
        1,
        101,
        vec![lvl(100, 2)],
        vec![lvl(101, 10)],
    ));
    let BookTransition::Synced(snapshot) = transition else {
        panic!("expected Synced transition, got {transition:?}");
    };
    assert_eq!(snapshot.state, BookSyncState::Synced { last_update_id: 104, epoch: 1 });
    assert_eq!(snapshot.bids, vec![lvl(100, 7)]);
    assert_eq!(snapshot.asks, vec![lvl(101, 4)]);

    // Stale delta ignored.
    assert!(matches!(
        book.apply_delta(&delta(Provider::Binance, 1, 103, 104, Some(102), vec![lvl(100, 99)], vec![])),
        BookTransition::IgnoredStale
    ));

    // Gap on `pu` clears book and archives gap.
    let gap_transition = book.apply_delta(&delta(
        Provider::Binance,
        1,
        106,
        107,
        Some(105),
        vec![lvl(100, 1)],
        vec![],
    ));
    let BookTransition::GapArchived(gap) = gap_transition else {
        panic!("expected GapArchived transition, got {gap_transition:?}");
    };
    assert_eq!(gap.reason, GapReason::SequenceGap);
    assert_eq!(gap.expected_sequence, 105);
    assert_eq!(gap.observed_sequence, 106);
    assert!(book.snapshot().bids.is_empty());
    assert!(book.snapshot().asks.is_empty());
}

#[test]
fn gateio_bridges_snapshot_and_detects_sequence_gap() {
    let mut book = OrderBookStateMachine::new(VenueBookRules::GateIo, 10);
    assert!(matches!(
        book.apply_delta(&delta(Provider::GateIo, 1, 10, 12, None, vec![lvl(200, 3)], vec![])),
        BookTransition::Buffered
    ));
    assert!(matches!(
        book.apply_snapshot(&snap(Provider::GateIo, 1, 10, vec![lvl(200, 1)], vec![lvl(201, 5)])),
        BookTransition::Synced(_)
    ));
    assert_eq!(book.snapshot().bids, vec![lvl(200, 3)]);

    // Jump from 12 to 15 triggers sequence gap.
    let gap_transition = book.apply_delta(&delta(
        Provider::GateIo,
        1,
        14,
        15,
        None,
        vec![lvl(200, 8)],
        vec![],
    ));
    assert!(matches!(
        gap_transition,
        BookTransition::GapArchived(gap) if gap.reason == GapReason::SequenceGap
    ));
}

#[test]
fn okx_detects_prev_seq_gap_and_computes_signed_crc32_checksum() {
    let mut book = OrderBookStateMachine::new(VenueBookRules::Okx, 10);
    assert!(matches!(
        book.apply_snapshot(&snap(Provider::Okx, 1, 50, vec![lvl(100, 2)], vec![lvl(101, 3)])),
        BookTransition::Synced(_)
    ));
    let gap_transition = book.apply_delta(&delta(
        Provider::Okx,
        1,
        52,
        52,
        Some(51),
        vec![lvl(100, 4)],
        vec![],
    ));
    assert!(matches!(
        gap_transition,
        BookTransition::GapArchived(gap) if gap.reason == GapReason::SequenceGap
    ));

    // Known OKX interleaved string checksum determinism.
    let c1 = okx_book_checksum(&[("100.0", "2"), ("99.5", "1")], &[("100.5", "3"), ("101.0", "4")]);
    let c2 = okx_book_checksum(&[("100.0", "2"), ("99.5", "1")], &[("100.5", "3"), ("101.0", "4")]);
    let c3 = okx_book_checksum(&[("100.0", "9"), ("99.5", "1")], &[("100.5", "3"), ("101.0", "4")]);
    assert_eq!(c1, c2);
    assert_ne!(c1, c3);
}

#[test]
fn crossed_book_clears_levels_and_marks_stale_gap() {
    let mut book = OrderBookStateMachine::new(VenueBookRules::Binance, 10);
    assert!(matches!(
        book.apply_snapshot(&snap(Provider::Binance, 1, 1, vec![lvl(100, 2)], vec![lvl(101, 3)])),
        BookTransition::Synced(_)
    ));
    let t = book.apply_delta(&delta(
        Provider::Binance,
        1,
        2,
        2,
        Some(1),
        vec![lvl(101, 5)],
        vec![],
    ));
    assert!(matches!(
        t,
        BookTransition::GapArchived(gap) if gap.reason == GapReason::CrossedBook
    ));
    assert!(matches!(
        book.snapshot().state,
        BookSyncState::StaleGap { reason: GapReason::CrossedBook, .. }
    ));
    assert!(book.snapshot().bids.is_empty());
    assert!(book.snapshot().asks.is_empty());
}

#[test]
fn buffered_delta_overflow_emits_recorder_overload_gap() {
    let mut book = OrderBookStateMachine::new(VenueBookRules::Binance, 10);
    for i in 1..=MAX_BUFFERED_DELTAS {
        let t = book.apply_delta(&delta(
            Provider::Binance,
            1,
            i as u64,
            i as u64,
            None,
            vec![lvl(100, 1)],
            vec![],
        ));
        assert!(matches!(t, BookTransition::Buffered));
    }
    let overflow = book.apply_delta(&delta(
        Provider::Binance,
        1,
        (MAX_BUFFERED_DELTAS + 1) as u64,
        (MAX_BUFFERED_DELTAS + 1) as u64,
        None,
        vec![lvl(100, 1)],
        vec![],
    ));
    assert!(matches!(
        overflow,
        BookTransition::GapArchived(gap) if gap.reason == GapReason::RecorderOverload
    ));
}

#[test]
fn state_hash_and_imbalance_are_deterministic_and_venue_tag_independent() {
    let mut binance = OrderBookStateMachine::new(VenueBookRules::Binance, 10);
    let mut gate = OrderBookStateMachine::new(VenueBookRules::GateIo, 10);
    let bids = vec![lvl(100, 6), lvl(99, 4)];
    let asks = vec![lvl(101, 2), lvl(102, 2)];
    let s1 = match binance.apply_snapshot(&snap(Provider::Binance, 1, 10, bids.clone(), asks.clone())) {
        BookTransition::Synced(s) => s,
        other => panic!("unexpected {other:?}"),
    };
    let s2 = match gate.apply_snapshot(&snap(Provider::GateIo, 1, 10, bids, asks)) {
        BookTransition::Synced(s) => s,
        other => panic!("unexpected {other:?}"),
    };
    assert_eq!(s1.state_hash(), s2.state_hash());
    assert!((s1.imbalance_ratio() - (10.0 - 4.0) / 14.0).abs() < 1e-12);
}
