#![forbid(unsafe_code)]

//! Deterministic integer-unit Level 2 order-book state machine and OKX CRC32 verification.
//!
//! No network, floating-point book keys, or implicit recovery live in this module.
//! Gaps, crossed books, checksum mismatches, and buffer overflows always clear active
//! levels and emit an explicit [`GapEvent`] until a fresh snapshot bridges continuity.

use std::collections::{BTreeMap, VecDeque};

use zt_protocol::{
    validate_price_level, DataStatus, DepthDeltaEvent, DepthSnapshotEvent, EventHeader, GapEvent,
    GapReason, PriceLevel,
};
use zt_storage::content_hash;

/// Maximum pre-snapshot deltas retained while awaiting a fresh L2 snapshot.
pub const MAX_BUFFERED_DELTAS: usize = 2_048;

const OKX_CHECKSUM_DEPTH: usize = 25;
const CRC32_POLY_REVERSED: u32 = 0xEDB8_8320;

/// Venue-specific continuity rules for bridging snapshots and applying deltas.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum VenueBookRules {
    /// Binance spot/futures snapshot bridge (`U <= lastUpdateId <= u`) and `pu == prev_u`.
    Binance,
    /// Gate.io futures bridge (`U <= seq + 1 && u > seq`) and `U <= seq + 1`.
    GateIo,
    /// Bybit v5 snapshot-reset + monotonic delta sequence checks.
    Bybit,
    /// OKX v5 `seqId` / `prevSeqId` continuity checks with optional CRC32 validation.
    Okx,
}

/// Current synchronization state of a local L2 order book.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BookSyncState {
    /// Waiting for an authoritative snapshot before publishing book depth.
    AwaitingSnapshot,
    /// Book levels reflect a verified snapshot plus continuous deltas.
    Synced {
        /// Last applied venue update identifier.
        last_update_id: u64,
        /// Connection epoch for the active snapshot bridge.
        epoch: u32,
    },
    /// Continuity failed; active levels are cleared until a fresh snapshot arrives.
    StaleGap {
        /// Next update identifier expected before the fault.
        expected: u64,
        /// Update identifier actually observed when the fault triggered.
        observed: u64,
        /// Specific cause recorded for audit and replay provenance.
        reason: GapReason,
    },
}

/// Point-in-time read-only snapshot emitted by [`OrderBookStateMachine`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BookSnapshot {
    /// Current synchronization state.
    pub state: BookSyncState,
    /// Last applied venue update identifier (`0` before sync).
    pub last_update_id: u64,
    /// Active connection epoch.
    pub epoch: u32,
    /// Resting bids sorted best-to-worst (descending price ticks).
    pub bids: Vec<PriceLevel>,
    /// Resting asks sorted best-to-worst (ascending price ticks).
    pub asks: Vec<PriceLevel>,
}

impl BookSnapshot {
    /// Computes a deterministic FNV-1a hash of the economic book state
    /// (sync status kind + sorted integer bid/ask levels), deliberately
    /// independent of venue-specific sequence numbers and provider tags.
    #[must_use]
    pub fn state_hash(&self) -> u64 {
        let mut buf = Vec::with_capacity(1 + (self.bids.len() + self.asks.len()) * 16 + 16);
        let state_tag = match self.state {
            BookSyncState::AwaitingSnapshot => 0_u8,
            BookSyncState::Synced { .. } => 1_u8,
            BookSyncState::StaleGap { .. } => 2_u8,
        };
        buf.push(state_tag);
        if let BookSyncState::StaleGap { reason, .. } = self.state {
            buf.push(gap_reason_code(reason));
        }
        buf.extend_from_slice(&(self.bids.len() as u64).to_le_bytes());
        for level in &self.bids {
            buf.extend_from_slice(&level.price_ticks.to_le_bytes());
            buf.extend_from_slice(&level.quantity.to_le_bytes());
        }
        buf.extend_from_slice(&(self.asks.len() as u64).to_le_bytes());
        for level in &self.asks {
            buf.extend_from_slice(&level.price_ticks.to_le_bytes());
            buf.extend_from_slice(&level.quantity.to_le_bytes());
        }
        content_hash(&buf)
    }

    /// Computes normalized bid/ask volume imbalance in `[-1.0, 1.0]`.
    #[must_use]
    pub fn imbalance_ratio(&self) -> f64 {
        let bid_vol: i128 = self.bids.iter().map(|l| i128::from(l.quantity)).sum();
        let ask_vol: i128 = self.asks.iter().map(|l| i128::from(l.quantity)).sum();
        let total = bid_vol.saturating_add(ask_vol);
        if total == 0 {
            0.0
        } else {
            (bid_vol - ask_vol) as f64 / total as f64
        }
    }
}

/// Outcome returned for each snapshot or delta fed into [`OrderBookStateMachine`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum BookTransition {
    /// Delta was retained while awaiting a fresh authoritative snapshot.
    Buffered,
    /// Snapshot (and any bridged deltas) established a verified live book.
    Synced(BookSnapshot),
    /// Continuous delta updated the live book.
    Updated(BookSnapshot),
    /// Out-of-date delta preceded the synced update identifier and was dropped.
    IgnoredStale,
    /// Continuity or integrity failed; book was cleared and a gap event emitted.
    GapArchived(GapEvent),
}

/// Bounded, deterministic integer-unit Level 2 order-book state machine.
#[derive(Clone, Debug)]
pub struct OrderBookStateMachine {
    rules: VenueBookRules,
    max_levels: usize,
    bids: BTreeMap<i64, i64>,
    asks: BTreeMap<i64, i64>,
    state: BookSyncState,
    last_update_id: Option<u64>,
    epoch: u32,
    buffered: VecDeque<DepthDeltaEvent>,
}

impl OrderBookStateMachine {
    /// Creates an empty state machine awaiting an initial snapshot.
    #[must_use]
    pub fn new(rules: VenueBookRules, max_levels: usize) -> Self {
        Self {
            rules,
            max_levels: max_levels.max(1),
            bids: BTreeMap::new(),
            asks: BTreeMap::new(),
            state: BookSyncState::AwaitingSnapshot,
            last_update_id: None,
            epoch: 0,
            buffered: VecDeque::new(),
        }
    }

    /// Returns the current synchronization state.
    #[must_use]
    pub fn state(&self) -> BookSyncState {
        self.state
    }

    /// Returns a read-only snapshot of the current book levels and sync state.
    #[must_use]
    pub fn snapshot(&self) -> BookSnapshot {
        let bids = self
            .bids
            .iter()
            .rev()
            .take(self.max_levels)
            .map(|(&price_ticks, &quantity)| PriceLevel {
                price_ticks,
                quantity,
            })
            .collect();
        let asks = self
            .asks
            .iter()
            .take(self.max_levels)
            .map(|(&price_ticks, &quantity)| PriceLevel {
                price_ticks,
                quantity,
            })
            .collect();
        BookSnapshot {
            state: self.state,
            last_update_id: self.last_update_id.unwrap_or(0),
            epoch: self.epoch,
            bids,
            asks,
        }
    }

    /// Forces a gap reset and clears all active book levels and pending deltas.
    #[allow(clippy::too_many_arguments)]
    pub fn force_gap(
        &mut self,
        header: EventHeader,
        symbol_id: u32,
        timestamp_ns: u64,
        available_at_ns: u64,
        epoch: u32,
        expected_sequence: u64,
        observed_sequence: u64,
        reason: GapReason,
    ) -> GapEvent {
        self.bids.clear();
        self.asks.clear();
        self.buffered.clear();
        self.last_update_id = None;
        self.epoch = epoch;
        self.state = BookSyncState::StaleGap {
            expected: expected_sequence,
            observed: observed_sequence,
            reason,
        };
        let mut gap_header = header;
        gap_header.data_status = DataStatus::Gap;
        GapEvent {
            header: gap_header,
            symbol_id,
            timestamp_ns,
            available_at_ns,
            connection_epoch: epoch,
            expected_sequence,
            observed_sequence,
            reason,
        }
    }

    /// Applies an authoritative L2 snapshot and bridges any contiguous buffered deltas.
    pub fn apply_snapshot(&mut self, event: &DepthSnapshotEvent) -> BookTransition {
        self.bids.clear();
        self.asks.clear();
        self.epoch = event.connection_epoch;
        self.apply_levels(&event.bids, &event.asks);

        if self.is_crossed() {
            return BookTransition::GapArchived(self.force_gap(
                event.header,
                event.symbol_id,
                event.timestamp_ns,
                event.available_at_ns,
                event.connection_epoch,
                event.last_update_id,
                event.last_update_id,
                GapReason::CrossedBook,
            ));
        }

        let mut seq = event.last_update_id;
        let pending = std::mem::take(&mut self.buffered);
        if matches!(self.rules, VenueBookRules::Binance | VenueBookRules::GateIo) {
            let mut bridged_first = false;
            for delta in pending {
                if delta.connection_epoch != event.connection_epoch {
                    continue;
                }
                let ok = match self.rules {
                    VenueBookRules::Binance => {
                        if delta.final_update_id < event.last_update_id {
                            continue;
                        }
                        if !bridged_first {
                            delta.first_update_id <= event.last_update_id
                                && delta.final_update_id >= event.last_update_id
                        } else {
                            delta.previous_update_id == Some(seq)
                                || (delta.previous_update_id.is_none()
                                    && delta.first_update_id <= seq.saturating_add(1)
                                    && delta.final_update_id >= seq)
                        }
                    }
                    VenueBookRules::GateIo => {
                        if delta.final_update_id <= seq {
                            continue;
                        }
                        if !bridged_first {
                            delta.first_update_id <= seq.saturating_add(1)
                                && delta.final_update_id > seq
                        } else {
                            delta.first_update_id <= seq.saturating_add(1)
                        }
                    }
                    _ => false,
                };
                if !ok {
                    continue;
                }
                bridged_first = true;
                self.apply_levels(&delta.bids, &delta.asks);
                seq = delta.final_update_id;
                if self.is_crossed() {
                    return BookTransition::GapArchived(self.force_gap(
                        delta.header,
                        delta.symbol_id,
                        delta.timestamp_ns,
                        delta.available_at_ns,
                        delta.connection_epoch,
                        seq,
                        delta.final_update_id,
                        GapReason::CrossedBook,
                    ));
                }
            }
        }

        self.last_update_id = Some(seq);
        self.state = BookSyncState::Synced {
            last_update_id: seq,
            epoch: event.connection_epoch,
        };
        BookTransition::Synced(self.snapshot())
    }

    /// Applies an incremental L2 delta, buffering before sync or clearing on gap/cross/overload.
    pub fn apply_delta(&mut self, event: &DepthDeltaEvent) -> BookTransition {
        let Some(prev_seq) = self.last_update_id else {
            if self.buffered.len() >= MAX_BUFFERED_DELTAS {
                return BookTransition::GapArchived(self.force_gap(
                    event.header,
                    event.symbol_id,
                    event.timestamp_ns,
                    event.available_at_ns,
                    event.connection_epoch,
                    0,
                    event.first_update_id,
                    GapReason::RecorderOverload,
                ));
            }
            self.buffered.push_back(event.clone());
            return BookTransition::Buffered;
        };

        if event.connection_epoch != self.epoch {
            return BookTransition::GapArchived(self.force_gap(
                event.header,
                event.symbol_id,
                event.timestamp_ns,
                event.available_at_ns,
                event.connection_epoch,
                prev_seq.saturating_add(1),
                event.first_update_id,
                GapReason::SnapshotRequired,
            ));
        }

        if event.final_update_id <= prev_seq {
            return BookTransition::IgnoredStale;
        }

        let contiguous = match self.rules {
            VenueBookRules::Binance => {
                event.previous_update_id == Some(prev_seq)
                    || (event.previous_update_id.is_none()
                        && event.first_update_id <= prev_seq.saturating_add(1))
            }
            VenueBookRules::GateIo => event.first_update_id <= prev_seq.saturating_add(1),
            VenueBookRules::Okx => {
                event.previous_update_id.is_none() || event.previous_update_id == Some(prev_seq)
            }
            VenueBookRules::Bybit => true,
        };

        if !contiguous {
            return BookTransition::GapArchived(self.force_gap(
                event.header,
                event.symbol_id,
                event.timestamp_ns,
                event.available_at_ns,
                event.connection_epoch,
                prev_seq.saturating_add(1),
                event.first_update_id,
                GapReason::SequenceGap,
            ));
        }

        self.apply_levels(&event.bids, &event.asks);
        if self.is_crossed() {
            return BookTransition::GapArchived(self.force_gap(
                event.header,
                event.symbol_id,
                event.timestamp_ns,
                event.available_at_ns,
                event.connection_epoch,
                prev_seq.saturating_add(1),
                event.final_update_id,
                GapReason::CrossedBook,
            ));
        }

        self.last_update_id = Some(event.final_update_id);
        self.state = BookSyncState::Synced {
            last_update_id: event.final_update_id,
            epoch: self.epoch,
        };
        BookTransition::Updated(self.snapshot())
    }

    fn apply_levels(&mut self, bids: &[PriceLevel], asks: &[PriceLevel]) {
        for level in bids {
            if validate_price_level(level).is_err() {
                continue;
            }
            if level.quantity == 0 {
                self.bids.remove(&level.price_ticks);
            } else {
                self.bids.insert(level.price_ticks, level.quantity);
                while self.bids.len() > self.max_levels {
                    self.bids.pop_first();
                }
            }
        }
        for level in asks {
            if validate_price_level(level).is_err() {
                continue;
            }
            if level.quantity == 0 {
                self.asks.remove(&level.price_ticks);
            } else {
                self.asks.insert(level.price_ticks, level.quantity);
                while self.asks.len() > self.max_levels {
                    self.asks.pop_last();
                }
            }
        }
    }

    fn is_crossed(&self) -> bool {
        match (self.bids.last_key_value(), self.asks.first_key_value()) {
            (Some((&best_bid, _)), Some((&best_ask, _))) => best_bid >= best_ask,
            _ => false,
        }
    }
}

/// Computes OKX's signed IEEE CRC32 checksum across up to 25 top interleaved
/// bid/ask `(price, size)` string pairs (`bid_px:bid_sz:ask_px:ask_sz:...`).
#[must_use]
pub fn okx_book_checksum(bids: &[(&str, &str)], asks: &[(&str, &str)]) -> i32 {
    let mut parts = String::new();
    let max_idx = bids.len().max(asks.len()).min(OKX_CHECKSUM_DEPTH);
    for idx in 0..max_idx {
        if let Some((px, sz)) = bids.get(idx) {
            if !parts.is_empty() {
                parts.push(':');
            }
            parts.push_str(px);
            parts.push(':');
            parts.push_str(sz);
        }
        if let Some((px, sz)) = asks.get(idx) {
            if !parts.is_empty() {
                parts.push(':');
            }
            parts.push_str(px);
            parts.push(':');
            parts.push_str(sz);
        }
    }
    crc32_ieee(parts.as_bytes()) as i32
}

fn crc32_ieee(bytes: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFF_u32;
    for &byte in bytes {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (CRC32_POLY_REVERSED & mask);
        }
    }
    !crc
}

fn gap_reason_code(reason: GapReason) -> u8 {
    match reason {
        GapReason::SequenceGap => 1,
        GapReason::ChecksumMismatch => 2,
        GapReason::CrossedBook => 3,
        GapReason::SnapshotRequired => 4,
        GapReason::RecorderOverload => 5,
    }
}
